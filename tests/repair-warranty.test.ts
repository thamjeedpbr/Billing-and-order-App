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
import { seal } from "../src/lib/db/secret-box";
import {
  addLine, lineInSchema, setLine, setLineSchema, deliver, deliverSchema, deliverBatch, deliverBatchSchema, changeStatus, createJobs, createJobsSchema, cancelJob, cancelSchema, reopen,
  claimWarranty, claimWarrantySchema, removeClaim, removeClaimSchema, deleteJob, editWarranty, editWarrantySchema, refundJob, refundSchema, getJob, listJobs, trackJobTx, findTrackToken, imeiInfo, warrantyCase, warrantyPrice, payState, repairBillNote, revealLock, deviceSuggestions,
} from "../src/lib/services/repair";
import { repairSettings, renderRepairMessage, warrantyStateText, warrantyDaysOf, REPAIR_DEFAULTS } from "../src/lib/services/repair-settings";
import { REPAIR_REPORTS } from "../src/lib/services/reports/repair";
import { whatsappRepairWarrantyScan } from "../src/lib/services/whatsapp";
import type { ReportFilters } from "../src/lib/reports/types";

// reads (getJob, list, reports) call getDb(): point it at the test's own rolled-back transaction
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** Repair round 2: warranty at Deliver, part warranty, product-warranty claims, refunds, the resolved flag, the public lookup. Rolled back. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
process.env.DB_CRED_KEY ??= Buffer.from(Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64");

const TZ = "Asia/Kolkata";
/** "today" is the shop's day */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const plus = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx); await expectContactBooks(tx);
    throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx, extraSettings: Record<string, unknown> = {}, repair: Record<string, unknown> = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const L = Number(loc!.id);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(usr!.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const settings = { ...(business.settings ?? {}), repair: { warrantyDays: 30, overrunPct: 1000, ...repair }, ...extraSettings };
  await tx.execute(sql`update businesses set settings = ${JSON.stringify(settings)}::jsonb, time_zone = ${TZ} where id = ${bid}`);
  const all = PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only");
  const mk = (perms: string[]) => ({
    user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L },
    business: { ...business, timeZone: TZ, enabledModules: { ...(business.enabledModules ?? {}), repair: true }, settings },
    permissions: new Set(perms), denied: new Set<string>(), locationIds: [L],
  } as unknown as Session);
  const session = mk(all);
  const tag = Math.floor(Math.random() * 1e8);
  const customer = async (name: string, mobile = "+919000061234") => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${name + " " + tag}, ${mobile}) returning id`))[0]!.id);
  const C = await customer("T-Warranty");
  const product = async (name: string, price: number, o: { stock?: boolean; cost?: number; warrantyId?: number } = {}) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, warranty_id) values (${bid}, ${name}, ${name + tag}, ${unit!.id}, ${o.stock ?? true}, ${o.warrantyId ?? null}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc, purchase_price_inc, purchase_price_exc) values (${bid}, ${p!.id}, ${name + tag}, ${price}, ${price}, ${o.cost ?? 0}, ${o.cost ?? 0}) returning id`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  const receive = async (pr: { productId: number; variationId: number }, qty: number, cost: number) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"r" + Math.random()}, ${bid}, ${L}, 'purchase', 'received', now(), ${usr!.id}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${pr.productId}, ${pr.variationId}, ${qty}) returning id`);
    await receiveStock(tx, { businessId: bid, locationId: L, variationId: pr.variationId, productId: pr.productId, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: Number(usr!.id), type: "purchase", qty, unitCost: cost });
  };
  const job = async (id: number) => (await tx.select().from(schema.repairJobs).where(sql`id = ${id}`))[0]!;
  const pay = (amount: number) => [{ paymentMethodId: Number(cash!.id), accountId: null, amount }];
  const jobs = (devices: Array<Record<string, unknown>>, advance = 0, contactId = C) => createJobs(tx, session, createJobsSchema.parse({ contactId, devices, advance: advance ? pay(advance) : [] }));
  const labour = (jobId: number, price: number, description = "Board work") => addLine(tx, session, lineInSchema.parse({ jobId, kind: "labour", description, unitPrice: price }));
  const lineWarranties = async (jobId: number) => [...await tx.execute<{ line: number; days: number; until: string | null }>(sql`select document_line_id::int as line, warranty_days::int as days, warranty_until::text as until from repair_line_warranties where job_id = ${jobId} order by document_line_id`)];
  const filters = (view = ""): ReportFilters => ({ from: plus(today(), -40), to: today(), range: "custom", locationId: null, params: {}, tz: TZ, sort: "", view, q: "" });
  const report = async (slug: string, view = "") => REPAIR_REPORTS.find((r) => r.slug === slug)!.run!(session, filters(view));
  return { bid, L, C, cashId: Number(cash!.id), userId: Number(usr!.id), session, mk, all, customer, product, receive, job, pay, jobs, labour, lineWarranties, report, tag };
}

run("repair round 2 — warranty, refunds, resolved flag, public lookup", () => {
  it("the warranty chosen at Deliver is kept: days, an explicit date, the Settings default, and \"no warranty\"", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [a, b, c, d, e] } = await f.jobs([{ model: "A" }, { model: "B" }, { model: "C" }, { model: "D" }, { model: "E" }]);
      // 3 months and a note
      const r1 = await deliver(tx, f.session, deliverSchema.parse({ jobId: a, warrantyDays: 90, warrantyNote: "Covers the display only" }));
      expect(r1.warrantyUntil).toBe(plus(today(), 90));
      expect((await f.job(a!))).toMatchObject({ warrantyUntil: plus(today(), 90), warrantyNote: "Covers the display only", status: "delivered" });
      // no warranty
      const r2 = await deliver(tx, f.session, deliverSchema.parse({ jobId: b, warrantyDays: 0 }));
      expect(r2.warrantyUntil).toBeNull();
      expect((await f.job(b!)).warrantyUntil).toBeNull();
      // an explicit last day wins over days
      const until = plus(today(), 45);
      await deliver(tx, f.session, deliverSchema.parse({ jobId: c, warrantyUntil: until, warrantyDays: 7 }));
      expect((await f.job(c!)).warrantyUntil).toBe(until);
      // nothing sent: the Settings default (30 days)
      await deliver(tx, f.session, deliverSchema.parse({ jobId: d }));
      expect((await f.job(d!)).warrantyUntil).toBe(plus(today(), 30));
      // a last day before the delivery day is refused
      await expect(deliver(tx, f.session, deliverSchema.parse({ jobId: e, warrantyUntil: plus(today(), -1) }))).rejects.toThrow(/before the device is handed back/);
      // the timeline says what was given
      const v = (await getJob(f.session, a!))!;
      expect(v.timeline.some((x) => /warranty till/.test(x.note ?? ""))).toBe(true);
      // the tracking page turns into the warranty card
      const t = (await trackJobTx(tx, (await f.job(a!)).publicToken))!;
      expect(t).toMatchObject({ warrantyUntil: plus(today(), 90), warrantyCover: "Covers the display only", today: today(), isResolved: true });
      expect(warrantyStateText(t.warrantyUntil, t.today)).toBe("Under warranty: 90 days left");
      expect(warrantyStateText(plus(today(), -3), today())).toBe("Warranty ended 3 days ago");
    });
  });

  it("the warranty can be claimed many times: dates, history across the jobs, list, New job lookup and report", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [a, b] } = await f.jobs([{ model: "A", imei: "356900000000117", problems: ["Display"] }, { model: "B" }]);
      const claim = (jobId: number, o: Record<string, unknown> = {}, session = f.session) => claimWarranty(tx, session, claimWarrantySchema.parse({ jobId, problem: "Dead again", ...o }));
      await expect(claim(a!)).rejects.toThrow(/Only a delivered job/);
      for (const id of [a!, b!]) await deliver(tx, f.session, deliverSchema.parse({ jobId: id, warrantyDays: id === a ? 30 : 0 }));
      await tx.execute(sql`update repair_jobs set delivered_at = now() - interval '10 days' where id = ${a}`);
      expect((await getJob(f.session, a!))!.claims).toEqual([]);
      // fixed on the spot, on an earlier day
      expect(await claim(a!, { claimedOn: plus(today(), -3), workDone: "Connector cleaned" })).toMatchObject({ count: 1, newJob: null });
      // refused: future, before delivery, no warranty, earlier day without the permission, no reopen permission
      await expect(claim(a!, { claimedOn: plus(today(), 1) })).rejects.toThrow(/future/);
      await expect(claim(a!, { claimedOn: plus(today(), -11) })).rejects.toThrow(/before the delivery/);
      await expect(claim(b!)).rejects.toThrow(/no warranty/);
      await expect(claim(a!, { claimedOn: plus(today(), -1) }, f.mk(f.all.filter((k) => k !== "repair.backdate")))).rejects.toThrow(/repair.backdate/);
      await expect(claim(a!, {}, f.mk(f.all.filter((k) => k !== "repair.reopen")))).rejects.toThrow(/repair.reopen/);
      // again, kept for repair: a linked warranty job, one claim (not two)
      const second = await claim(a!, { newJob: true });
      expect(second.count).toBe(2);
      const c = second.newJob!.id;
      expect(await f.job(c)).toMatchObject({ isWarranty: true, warrantyKind: "repair", reopenedFromJobId: a });
      // Came back makes a claim too, without a row
      const back = await reopen(tx, f.session, { jobId: a! });
      for (const id of [a!, c, back.id]) expect((await getJob(f.session, id))!.claims.map((x) => [x.jobId, x.newJob?.id ?? null, x.workDone])).toEqual(expect.arrayContaining([[a, null, "Connector cleaned"], [a, c, null], [a, back.id, null]]));
      expect((await getJob(f.session, a!))!.claims).toHaveLength(3);
      expect((await getJob(f.session, a!))!.claims.at(-1)!.claimedOn).toBe(plus(today(), -3));
      // where staff look: the list, its filter, New job's lookup, the report
      expect((await listJobs(f.session, { tab: "delivered", warranty: "claimed" })).rows.filter((r) => r.id === a || r.id === b).map((r) => [r.id, r.claims])).toEqual([[a, 3]]);
      expect((await imeiInfo(f.session, "356900000000117"))!.jobs.find((j) => j.id === a)!.claims).toEqual({ count: 3, last: today() });
      const rep = (await f.report("repair-warranty-claims", "history")).rows.filter((r) => r._href === `/repairs/${a}`);
      expect(rep.map((r) => Number(r.claim_no)).sort()).toEqual([1, 2, 3]);
      // mistakes: a claim is removed with a reason; one with a job goes with that job
      const rows = (await getJob(f.session, a!))!.claims;
      const rm = (claimId: number) => removeClaim(tx, f.session, removeClaimSchema.parse({ jobId: a, claimId, reason: "By mistake" }));
      await expect(rm(second.id)).rejects.toThrow(/Delete that job/);
      await rm(rows.at(-1)!.id!);
      await deleteJob(tx, f.session, { jobId: c, reason: "By mistake" });
      await deleteJob(tx, f.session, { jobId: back.id, reason: "By mistake" });
      expect((await getJob(f.session, a!))!.claims).toEqual([]);
      // the warranty is over: no claim
      await tx.execute(sql`update repair_jobs set warranty_until = ${plus(today(), -1)}::date where id = ${a}`);
      await expect(claim(a!)).rejects.toThrow(/warranty ended/);
    });
  });

  it("Deliver whole batch gives every delivered job the same warranty", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [a, b] } = await f.jobs([{ model: "A" }, { model: "B" }]);
      for (const id of [a!, b!]) { await f.labour(id, 200); await changeStatus(tx, f.session, { jobId: id, to: "ready" }); }
      await deliverBatch(tx, f.session, deliverBatchSchema.parse({ jobId: a, payments: f.pay(400), warrantyDays: 180, warrantyNote: "Battery and board" }));
      for (const id of [a!, b!]) expect(await f.job(id)).toMatchObject({ status: "delivered", warrantyUntil: plus(today(), 180), warrantyNote: "Battery and board" });
    });
  });

  it("a part carries its own warranty (from the product), and a part warranty that outlasts the job's makes the returning job a warranty job", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      expect(warrantyDaysOf(6, "months")).toBe(180);
      expect(warrantyDaysOf(1, "years")).toBe(365);
      expect(warrantyDaysOf(null, "months")).toBeNull();
      const [w] = await tx.execute<{ id: number }>(sql`insert into warranties (business_id, name, duration, duration_unit) values (${f.bid}, ${"T-6m " + f.tag}, 6, 'months') returning id`);
      const battery = await f.product("T-Battery", 900, { cost: 400, warrantyId: Number(w!.id) });
      const glass = await f.product("T-Glass", 300, { cost: 100 });
      await f.receive(battery, 5, 400); await f.receive(glass, 5, 100);
      const { ids: [id] } = await f.jobs([{ model: "P1", imei: `35${f.tag}0001` }]);
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "part", variationId: battery.variationId }));   // product warranty → 180 days
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "part", variationId: glass.variationId }));     // no product warranty → none
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "outside", description: "Speaker", unitPrice: 200, cost: 80, warrantyDays: 30 }));
      expect((await f.lineWarranties(id!)).map((x) => [x.days, x.until])).toEqual([[180, null], [30, null]]);
      // the warranty rides along when the lines are re-saved, and can be changed on the line
      const v0 = (await getJob(f.session, id!))!;
      const glassLine = v0.lines.find((l) => l.name === "T-Glass")!;
      expect(v0.lines.map((l) => l.warrantyDays)).toEqual([180, null, 30]);
      await setLine(tx, f.session, setLineSchema.parse({ jobId: id, lineId: glassLine.lineId, quantity: 1, warrantyDays: 90 }));
      expect((await f.lineWarranties(id!)).map((x) => x.days)).toEqual([180, 90, 30]);
      // deliver with a 7-day job warranty: each part's last day counts from the delivery day
      await deliver(tx, f.session, deliverSchema.parse({ jobId: id, payments: f.pay(1400), warrantyDays: 7 }));
      expect((await f.lineWarranties(id!)).map((x) => x.until)).toEqual([plus(today(), 180), plus(today(), 90), plus(today(), 30)]);
      const t = (await trackJobTx(tx, (await f.job(id!)).publicToken))!;
      expect(t.partWarranties.map((p) => p.name)).toEqual(["T-Battery", "T-Glass", "Speaker"]);
      // the job's own warranty has run out; the battery's has not → the returning job is still a warranty job
      await tx.execute(sql`update repair_jobs set warranty_until = ${plus(today(), -1)}::date where id = ${id}`);
      const wc = await warrantyCase(tx, f.bid, today(), { fromJob: await f.job(id!) });
      expect(wc).toMatchObject({ kind: "repair", jobCovered: false, until: plus(today(), 180) });
      const back = await reopen(tx, f.session, { jobId: id! });
      expect(back).toMatchObject({ isWarranty: true, warrantyKind: "repair" });
      expect((await f.job(back.id)).description).toMatch(/part warranty: T-Battery till/);
      // the same check from intake by IMEI: one line says which case applies
      const info = (await imeiInfo(f.session, `35${f.tag}0001`))!;
      expect(info.warranty).toMatchObject({ kind: "repair", jobId: id });
      expect(info.warrantyText).toMatch(/part warranty still runs/);
      // once every part warranty has ended too, a returning job is billed normally
      await tx.execute(sql`update repair_line_warranties set warranty_until = ${plus(today(), -1)}::date where job_id = ${id}`);
      const again = await reopen(tx, f.session, { jobId: id! });
      expect(again.isWarranty).toBe(false);
    });
  });

  it("the warranty can be changed after delivery only with repair.edit_warranty; the change is audited and on the timeline", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const part = await f.product("T-Screen", 500, { cost: 200 });
      await f.receive(part, 2, 200);
      const { ids: [id, open] } = await f.jobs([{ model: "A" }, { model: "Open" }]);
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "part", variationId: part.variationId, warrantyDays: 30 }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: id, payments: f.pay(500), warrantyDays: 30 }));
      const noPerm = f.mk(f.all.filter((k) => k !== "repair.edit_warranty"));
      const to = plus(today(), 120);
      await expect(editWarranty(tx, noPerm, editWarrantySchema.parse({ jobId: id, warrantyUntil: to, warrantyNote: null }))).rejects.toThrow(/repair\.edit_warranty/);
      expect((await f.job(id!)).warrantyUntil).toBe(plus(today(), 30));
      // an open job has no warranty to change
      await expect(editWarranty(tx, f.session, editWarrantySchema.parse({ jobId: open, warrantyUntil: to }))).rejects.toThrow(/Only a delivered job/);
      await expect(editWarranty(tx, f.session, editWarrantySchema.parse({ jobId: id, warrantyUntil: plus(today(), -5) }))).rejects.toThrow(/before the delivery date/);
      const lineId = (await f.lineWarranties(id!))[0]!.line;
      const r = await editWarranty(tx, f.session, editWarrantySchema.parse({ jobId: id, warrantyUntil: to, warrantyNote: "Extended as goodwill", parts: [{ lineId, warrantyUntil: plus(today(), 200) }] }));
      expect(r.changed).toBe(true);
      expect(await f.job(id!)).toMatchObject({ warrantyUntil: to, warrantyNote: "Extended as goodwill" });
      expect((await f.lineWarranties(id!))[0]).toMatchObject({ until: plus(today(), 200), days: 200 });
      const [audit] = await tx.execute<{ changes: { from: { warrantyUntil: string }; to: { warrantyUntil: string }; parts: unknown[] } }>(sql`select changes from audit_logs where entity = 'repair_job' and entity_id = ${id} and action = 'warranty_changed'`);
      expect(audit!.changes.from.warrantyUntil).toBe(plus(today(), 30));
      expect(audit!.changes.to.warrantyUntil).toBe(to);
      expect(audit!.changes.parts).toHaveLength(1);
      expect((await getJob(f.session, id!))!.timeline.some((x) => /^Warranty changed: till /.test(x.note ?? ""))).toBe(true);
      // removing the warranty, and saving the same values again changes nothing
      await editWarranty(tx, f.session, editWarrantySchema.parse({ jobId: id, warrantyUntil: null, warrantyNote: "Extended as goodwill" }));
      expect((await f.job(id!)).warrantyUntil).toBeNull();
      expect((await editWarranty(tx, f.session, editWarrantySchema.parse({ jobId: id, warrantyUntil: null, warrantyNote: "Extended as goodwill" }))).changed).toBe(false);
      // the sale bill prints one line with the job number and the warranty date
      await editWarranty(tx, f.session, editWarrantySchema.parse({ jobId: id, warrantyUntil: "2031-03-09", warrantyNote: null }));
      expect(await repairBillNote(tx, f.bid, (await f.job(id!)).saleDocumentId!)).toBe(`Repair job ${(await f.job(id!)).jobNo} · Repair warranty till 09 Mar 2031`);
    });
  });

  it("a phone we sold, still under product warranty, becomes a warranty job with its own pricing rule", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      // product claims: parts free, labour normal — repair re-entries: parts at cost, labour free
      const f = await fixture(tx, {}, { warrantyLabour: "free", warrantyParts: "cost", productWarrantyLabour: "normal", productWarrantyParts: "free" });
      const rs = repairSettings(f.session.business!.settings);
      expect(warrantyPrice(rs, "part", 300, 120, "product")).toBe(0);
      expect(warrantyPrice(rs, "labour", 300, 0, "product")).toBe(300);
      expect(warrantyPrice(rs, "part", 300, 120, "repair")).toBe(120);
      // with no product rule saved, a product claim follows the repair rule
      expect(repairSettings({ repair: { warrantyParts: "free" } }).productWarrantyParts).toBe("free");
      expect(warrantyPrice(REPAIR_DEFAULTS, "part", 300, 120, "product")).toBe(120);
      const phone = await f.product("T-Phone", 15000, { cost: 12000 });
      const sold = `86${f.tag}0011`, old = `86${f.tag}0022`;
      await tx.execute(sql`insert into product_serials (business_id, product_id, variation_id, serial_number, status, sold_at, warranty_until) values
        (${f.bid}, ${phone.productId}, ${phone.variationId}, ${sold}, 'sold', now(), ${plus(today(), 200)}::date),
        (${f.bid}, ${phone.productId}, ${phone.variationId}, ${old}, 'sold', now() - interval '2 years', ${plus(today(), -10)}::date)`);
      const info = (await imeiInfo(f.session, sold))!;
      expect(info.warranty).toMatchObject({ kind: "product", until: plus(today(), 200) });
      expect(info.warrantyText).toMatch(/under product warranty till/);
      expect((await imeiInfo(f.session, old))!.warranty).toBeNull();
      const { ids: [claim, expired, declined] } = await f.jobs([{ imei: sold }, { imei: old }, { imei: sold, warrantyClaim: false }]);
      expect(await f.job(claim!)).toMatchObject({ isWarranty: true, warrantyKind: "product", reopenedFromJobId: null });
      expect(await f.job(expired!)).toMatchObject({ isWarranty: false, warrantyKind: null });
      expect(await f.job(declined!)).toMatchObject({ isWarranty: false, warrantyKind: null });   // staff unticked it (say physical damage)
      const part = await f.product("T-Port", 400, { cost: 150 });
      const svc = await f.product("T-Fit", 250, { stock: false });
      await addLine(tx, f.session, lineInSchema.parse({ jobId: claim, kind: "part", variationId: part.variationId }));
      await addLine(tx, f.session, lineInSchema.parse({ jobId: claim, kind: "labour", variationId: svc.variationId }));
      const v = (await getJob(f.session, claim!))!;
      expect(v.lines.map((l) => Number(l.unitPrice))).toEqual([0, 250]);   // part free, labour at the normal price
      // the same product under the normal (non-warranty) job is at the full price
      await addLine(tx, f.session, lineInSchema.parse({ jobId: expired, kind: "part", variationId: part.variationId }));
      expect(Number((await getJob(f.session, expired!))!.lines[0]!.unitPrice)).toBe(400);
      // the claims report counts it as a claim on a phone we sold
      const rep = await f.report("repair-warranty-claims", "jobs");
      expect(rep.rows.filter((r) => r.claim === "Phone we sold").length).toBeGreaterThanOrEqual(1);
      expect((await f.report("repair-warranty-claims", "part")).rows.some((r) => r.part === "T-Port")).toBe(true);
      await f.report("repair-warranty-claims", "technician");
    });
  });

  it("came back at intake: the earlier job is picked, device lock kept, and a repair still under warranty makes it a warranty job", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const imei = `35${f.tag}0777`;
      const { ids: [first, cancelled] } = await f.jobs([{ imei, brand: "Vivo", model: "Y20", problems: ["Display"], lockType: "pin", lockSecret: "4321" }, { model: "Never fixed", lockType: "pin", lockSecret: "9999" }]);
      await deliver(tx, f.session, deliverSchema.parse({ jobId: first, warrantyDays: 30 }));
      await cancelJob(tx, f.session, cancelSchema.parse({ jobId: cancelled, as: "returned_unrepaired", reason: "No part" }));
      // typed IMEI alone finds the repair warranty and links the new job to the first one
      const { ids: [byImei] } = await f.jobs([{ imei, problems: ["Display"] }]);
      expect(await f.job(byImei!)).toMatchObject({ isWarranty: true, warrantyKind: "repair", reopenedFromJobId: first });
      // picked at intake from a returned-unrepaired job: linked, lock kept, no warranty
      const { ids: [picked] } = await f.jobs([{ model: "Never fixed", cameBackFromJobId: cancelled, keepLock: true }]);
      expect(await f.job(picked!)).toMatchObject({ isWarranty: false, reopenedFromJobId: cancelled, lockType: "pin" });
      expect((await revealLock(tx, f.session, { jobId: picked! })).secret).toBe("9999");
      expect((await getJob(f.session, cancelled!))!.cameBackAs.map((j) => j.id)).toEqual([picked]);
      // Came back also works from a returned / cancelled job; an open job can't come back
      const back = await reopen(tx, f.session, { jobId: cancelled! });
      expect(back.isWarranty).toBe(false);
      await expect(reopen(tx, f.session, { jobId: byImei! })).rejects.toThrow(/still open/);
      await expect(f.jobs([{ model: "X", cameBackFromJobId: byImei }])).rejects.toThrow(/still open/);
      // brand / model suggestions come from past jobs
      const sug = await deviceSuggestions(f.session);
      expect(sug.brands).toContain("Vivo");
      expect(sug.models.some((m) => m.model === "Y20" && m.brand === "Vivo")).toBe(true);
    });
  });

  it("the warranty filter on the list: claims, delivered and under warranty, ending in 7 days, the customer's own warranty", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [long, soon, none, own] } = await f.jobs([{ model: "Long" }, { model: "Soon" }, { model: "None" }, { model: "Own", intakeWarranty: true, intakeWarrantyNote: "Brand warranty" }]);
      await deliver(tx, f.session, deliverSchema.parse({ jobId: long, warrantyDays: 90 }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: soon, warrantyDays: 5 }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: none, warrantyDays: 0 }));
      const claim = await reopen(tx, f.session, { jobId: long! });
      const ids = async (q: Parameters<typeof listJobs>[1]) => (await listJobs(f.session, { contactId: f.C, pageSize: 100, ...q })).rows.map((r) => r.id).sort();
      expect(await ids({ tab: "open", warranty: "claims" })).toEqual([claim.id]);
      expect(await ids({ tab: "open", warranty: true })).toEqual([claim.id]);            // the old toggle still means claims
      expect(await ids({ tab: "delivered", warranty: "active" })).toEqual([long, soon].sort());
      expect(await ids({ tab: "delivered", warranty: "ending" })).toEqual([soon]);
      expect(await ids({ tab: "open", warranty: "intake" })).toEqual([own]);
      expect(await ids({ tab: "delivered" })).toEqual([long, soon, none].sort());
      // a job with no warranty of its own still counts as "under warranty" while a part's warranty runs
      const part = await f.product("T-Batt2", 500, { cost: 100 });
      await f.receive(part, 1, 100);
      const { ids: [p] } = await f.jobs([{ model: "PartOnly" }]);
      await addLine(tx, f.session, lineInSchema.parse({ jobId: p, kind: "part", variationId: part.variationId, warrantyDays: 60 }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: p, payments: f.pay(500), warrantyDays: 0 }));
      expect(await ids({ tab: "delivered", warranty: "active" })).toEqual([long, soon, p].sort());
      // the row carries the warranty date for the list
      const row = (await listJobs(f.session, { tab: "delivered", contactId: f.C })).rows.find((r) => r.id === soon)!;
      expect(row).toMatchObject({ warrantyUntil: plus(today(), 5), isResolved: true });
    });
  });

  it("a refund is capped at what was paid — the advance before delivery, the bill after — and the job shows it", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const refund = (jobId: number, amount: number, note: string | null = null) => refundJob(tx, f.session, refundSchema.parse({ jobId, amount, paymentMethodId: f.cashId, note }));
      // ── before delivery: the advance
      const { ids: [a] } = await f.jobs([{ model: "Adv" }], 500);
      expect((await walletBalance(tx, f.C)).toNumber()).toBe(500);
      await expect(refund(a!, 600)).rejects.toThrow(/Only 500\.00 can be given back/);
      await refund(a!, 200, "Customer asked");
      expect((await walletBalance(tx, f.C)).toNumber()).toBe(300);
      let v = (await getJob(f.session, a!))!;
      expect(v.money).toMatchObject({ advanceTaken: "500.00", advanceLeft: "300.00", refunded: "200.00", refundable: "300.00" });
      expect(payState({ total: v.money.total, due: v.money.due, paid: v.money.received, refunded: v.money.refunded }).key).toBe("part_refunded");
      expect(v.payments.map((p) => [p.kind, p.amount])).toEqual(expect.arrayContaining([["advance", "500.00"], ["refund", "200.00"]]));
      expect(v.payments.find((p) => p.kind === "refund")!.user).toBeTruthy();
      await refund(a!, 300);
      await expect(refund(a!, 1)).rejects.toThrow(/nothing to give back/);
      v = (await getJob(f.session, a!))!;
      expect(v.money).toMatchObject({ advanceLeft: "0.00", refunded: "500.00" });
      expect(payState({ total: v.money.total, due: v.money.due, paid: v.money.received, refunded: v.money.refunded }).key).toBe("refunded");
      expect((await walletBalance(tx, f.C)).toNumber()).toBe(0);
      // the list row says the same, and a job with no money can't refund
      const row = (await listJobs(f.session, { tab: "open", contactId: f.C })).rows.find((r) => r.id === a)!;
      expect(row).toMatchObject({ paid: "500.0000", refunded: "500.0000" });
      const { ids: [empty] } = await f.jobs([{ model: "NoMoney" }]);
      await expect(refund(empty!, 10)).rejects.toThrow(/nothing to give back/);

      // ── after delivery: against the bill (advance 300 used on it + 700 cash)
      const { ids: [b] } = await f.jobs([{ model: "Billed" }], 300);
      await f.labour(b!, 1000);
      await deliver(tx, f.session, deliverSchema.parse({ jobId: b, payments: f.pay(700) }));
      const billId = (await f.job(b!)).saleDocumentId!;
      await expect(refund(b!, 1200)).rejects.toThrow(/Only 1000\.00 can be given back/);
      const r = await refund(b!, 400, "Fault came back");
      expect(r.creditNote?.docNo).toBeTruthy();
      const [note] = await tx.execute<{ type: string; parent_id: number; grand_total: string; paid_total: string }>(sql`select type, parent_id::int, grand_total, paid_total from documents where id = ${r.creditNote!.id}`);
      expect(note).toMatchObject({ type: "sale_return", parent_id: billId });
      expect(Number(note!.grand_total)).toBe(400);
      expect(Number(note!.paid_total)).toBe(400);          // paid out at once: nothing left as the customer's credit
      expect((await walletBalance(tx, f.C)).toNumber()).toBe(0);
      v = (await getJob(f.session, b!))!;
      expect(v.money).toMatchObject({ paid: "1000.00", received: "1000.00", refunded: "400.00", refundable: "600.00" });
      expect(v.payments.filter((p) => p.kind === "refund").map((p) => p.amount)).toEqual(["400.00"]);
      expect(v.payments.filter((p) => p.kind !== "refund").map((p) => p.amount).sort()).toEqual(["300.00", "700.00"]);
      expect(v.timeline.some((x) => /Refund 400\.00 given back \(credit note/.test(x.note ?? ""))).toBe(true);
      await refund(b!, 600);
      await expect(refund(b!, 1)).rejects.toThrow(/nothing to give back|Only 0\.00/);
      const bill = (await tx.execute<{ grand_total: string; paid_total: string }>(sql`select grand_total, paid_total from documents where id = ${billId}`))[0]!;
      expect(Number(bill.paid_total)).toBe(1000);           // the bill itself is untouched: the refunds are credit notes
    });
  });

  it("the resolved flag: set at Ready / Deliver / Return, cleared when the job goes back, and the follow-up list", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [a, b, c, d] } = await f.jobs([{ model: "A" }, { model: "B" }, { model: "C" }, { model: "D" }]);
      expect((await f.job(a!)).isResolved).toBeNull();
      await changeStatus(tx, f.session, { jobId: a!, to: "ready", resolved: false, note: "Works only on charger" });
      expect((await f.job(a!)).isResolved).toBe(false);
      await changeStatus(tx, f.session, { jobId: a!, to: "in_progress" });
      expect(await f.job(a!)).toMatchObject({ isResolved: null, readyAt: null });
      await changeStatus(tx, f.session, { jobId: a!, to: "ready" });
      expect((await f.job(a!)).isResolved).toBe(true);
      // Deliver keeps what Ready said unless told otherwise
      await changeStatus(tx, f.session, { jobId: b!, to: "ready", resolved: false });
      await deliver(tx, f.session, deliverSchema.parse({ jobId: b }));
      expect((await f.job(b!)).isResolved).toBe(false);
      await deliver(tx, f.session, deliverSchema.parse({ jobId: a, resolved: true }));
      expect((await f.job(a!)).isResolved).toBe(true);
      // Return unrepaired marked "not resolved"; a plain cancel leaves it unmarked
      await cancelJob(tx, f.session, cancelSchema.parse({ jobId: c, as: "returned_unrepaired", reason: "Board dead", resolved: false }));
      await cancelJob(tx, f.session, cancelSchema.parse({ jobId: d, as: "cancelled", reason: "Customer changed mind" }));
      expect((await f.job(c!)).isResolved).toBe(false);
      expect((await f.job(d!)).isResolved).toBeNull();
      const list = (q: Parameters<typeof listJobs>[1]) => listJobs(f.session, { contactId: f.C, pageSize: 100, ...q });
      const follow = await list({ tab: "follow_up" });
      expect(follow.rows.map((r) => r.id).sort()).toEqual([b, c].sort());
      expect(follow.counts.follow_up).toBe(2);
      expect((await list({ tab: "delivered", resolved: "no" })).rows.map((r) => r.id)).toEqual([b]);
      expect((await list({ tab: "delivered", resolved: "yes" })).rows.map((r) => r.id)).toEqual([a]);
      // once the device comes back as a new job, the old one leaves the follow-up list
      await reopen(tx, f.session, { jobId: b! });
      expect((await list({ tab: "follow_up" })).rows.map((r) => r.id)).toEqual([c]);
      expect((await trackJobTx(tx, (await f.job(a!)).publicToken))!.isResolved).toBe(true);
      expect((await trackJobTx(tx, (await f.job(c!)).publicToken))!.isResolved).toBe(false);
    });
  });

  it("Ready and Delivered can be set in the past only with repair.backdate; the warranty counts from the real delivery day", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [a, b] } = await f.jobs([{ model: "A" }, { model: "B" }]);
      // the device came in 10 days ago
      await tx.execute(sql`update repair_jobs set created_at = now() - interval '10 days' where id in (${a}, ${b})`);
      const noBack = f.mk(f.all.filter((k) => k !== "repair.backdate"));
      const day = plus(today(), -3);
      await expect(changeStatus(tx, noBack, { jobId: a!, to: "ready", at: `${day}T10:30` })).rejects.toThrow(/repair\.backdate/);
      await expect(changeStatus(tx, f.session, { jobId: a!, to: "ready", at: `${plus(today(), 2)}T10:30` })).rejects.toThrow(/future/);
      await expect(changeStatus(tx, f.session, { jobId: a!, to: "ready", at: `${plus(today(), -30)}T10:30` })).rejects.toThrow(/before the device came in/);
      await changeStatus(tx, f.session, { jobId: a!, to: "ready", at: `${day}T10:30` });
      const j = await f.job(a!);
      expect(new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(j.readyAt!)).toBe(day);
      await deliver(tx, f.session, deliverSchema.parse({ jobId: a, deliveredAt: `${plus(today(), -2)}T18:00`, warrantyDays: 30 }));
      const done = await f.job(a!);
      expect(new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(done.deliveredAt!)).toBe(plus(today(), -2));
      expect(done.warrantyUntil).toBe(plus(today(), 28));
      await expect(deliver(tx, noBack, deliverSchema.parse({ jobId: b, deliveredAt: `${day}T18:00` }))).rejects.toThrow(/repair\.backdate/);
    });
  });

  it("the public lookup needs the job number and the last 4 digits of the mobile, and gives nothing for a wrong pair", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const other = await f.customer("T-Other", "+919111175678");
      const { ids: [mine], jobNos: [no] } = await f.jobs([{ model: "Mine" }]);
      const { jobNos: [otherNo] } = await f.jobs([{ model: "Theirs" }], 0, other);
      const token = (await f.job(mine!)).publicToken;
      expect(await findTrackToken(tx, f.bid, no!, "1234")).toBe(token);
      expect(await findTrackToken(tx, f.bid, ` ${no!.toLowerCase()} `, "1234")).toBe(token);      // typed in lower case with spaces
      expect(await findTrackToken(tx, null, no!, "1234")).toBe(token);                             // no shop given: the pair must single one job out
      expect(await findTrackToken(tx, f.bid, no!, "5678")).toBeNull();                             // someone else's digits
      expect(await findTrackToken(tx, f.bid, otherNo!, "1234")).toBeNull();                        // someone else's job
      expect(await findTrackToken(tx, f.bid, "JOB-00-999999", "1234")).toBeNull();
      expect(await findTrackToken(tx, f.bid, no!, "")).toBeNull();                                 // never by job number alone
      expect(await findTrackToken(tx, f.bid, "", "1234")).toBeNull();                              // never by mobile alone
      expect(await findTrackToken(tx, f.bid, "%", "1234")).toBeNull();                             // no wildcards
      expect(await findTrackToken(tx, f.bid, no!, "12345")).toBeNull();
      expect(await findTrackToken(tx, f.bid + 999, no!, "1234")).toBeNull();                       // another shop
      // a deleted or internal job is never found
      await tx.execute(sql`update repair_jobs set deleted_at = now() where id = ${mine}`);
      expect(await findTrackToken(tx, f.bid, no!, "1234")).toBeNull();
    });
  });

  it("the warranty expiring report lists jobs and parts ending in the window; trend and ageing run", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const part = await f.product("T-Cam", 500, { cost: 100 });
      await f.receive(part, 1, 100);
      const { ids: [soon, later, parts], jobNos: [soonNo, laterNo, partsNo] } = await f.jobs([{ model: "Soon" }, { model: "Later" }, { model: "Parts" }]);
      await deliver(tx, f.session, deliverSchema.parse({ jobId: soon, warrantyDays: 5, warrantyNote: "Same fault only" }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: later, warrantyDays: 60 }));
      await addLine(tx, f.session, lineInSchema.parse({ jobId: parts, kind: "part", variationId: part.variationId, warrantyDays: 3 }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: parts, payments: f.pay(500), warrantyDays: 0 }));
      const week = await f.report("repair-warranty-expiring", "7");
      const mine = (rows: typeof week.rows) => rows.filter((r) => [soonNo, laterNo, partsNo].includes(String(r.job_no)));
      expect(mine(week.rows).map((r) => [r.job_no, r.covers, Number(r.days_left)])).toEqual([[partsNo, "Part: T-Cam", 3], [soonNo, "Whole repair", 5]]);
      expect(mine(week.rows).find((r) => r.job_no === soonNo)).toMatchObject({ until: plus(today(), 5), note: "Same fault only" });
      const quarter = await f.report("repair-warranty-expiring", "90");
      expect(mine(quarter.rows).map((r) => r.job_no)).toEqual([partsNo, soonNo, laterNo]);
      // daily trend: today has the 3 received and 3 delivered; ageing: all delivered, so none of these is open
      const trend = await f.report("repair-daily-trend");
      const t = trend.rows.find((r) => r.day === today())!;
      expect(Number(t.received)).toBeGreaterThanOrEqual(3);
      expect(Number(t.delivered)).toBeGreaterThanOrEqual(3);
      const { ids: [open] } = await f.jobs([{ model: "Old" }]);
      await tx.execute(sql`update repair_jobs set created_at = now() - interval '40 days' where id = ${open}`);
      const age = await f.report("repair-ageing", "buckets");
      expect(Number(age.rows.find((r) => r.bucket === "More than 30 days")!.jobs)).toBeGreaterThanOrEqual(1);
      expect((await f.report("repair-ageing", "jobs")).rows.some((r) => Number(r.age) >= 40)).toBe(true);
    });
  });

  it("messages: {warranty_until} and {warranty_note} fill in, and the warranty-ending reminder queues once for opted-in jobs", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const vars = { customer: "Anu", job_no: "JOB-1", device: "X1", status: "delivered", total: "₹500", due: "₹0", estimate: "", promised: "", track_link: "https://x/t/1", shop: "Shop", shop_phone: "", warranty: "2026-12-01" };
      expect(renderRepairMessage("Till {warranty_until}. {warranty_note}{warranty_line}", { ...vars, warranty_until: "01 Dec 2026", warranty_note: "Display only." })).toBe("Till 01 Dec 2026. Display only. Repair warranty till 2026-12-01.");
      expect(renderRepairMessage("W:{warranty_until}|{warranty_note}|", { ...vars, warranty: "" })).toBe("W:||");
      expect(REPAIR_DEFAULTS.accessories).toContain("Warranty card");
      const events = { repair_warranty_ending: { on: true, template: "t_warranty" } };
      const f = await fixture(tx, { whatsapp: { enabled: true, phoneNumberId: "1098765", language: "en", countryCode: "91", linkBase: "https://shop.example.test", events, accessToken: await seal("T") } }, { warrantyNudgeDays: 7 });
      const { ids: [soon, optedOut, far, none] } = await f.jobs([{ model: "Soon" }, { model: "Off", waUpdates: false }, { model: "Far" }, { model: "None" }]);
      await deliver(tx, f.session, deliverSchema.parse({ jobId: soon, warrantyDays: 3 }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: optedOut, warrantyDays: 3 }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: far, warrantyDays: 60 }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: none, warrantyDays: 0 }));
      const biz = f.session.business!;
      const queued = async () => [...await tx.execute<{ id: number; params: string[] }>(sql`
        select (payload->>'entityId')::int as id, payload->'params' as params from jobs where kind = 'whatsapp_send' and business_id = ${f.bid} and payload->>'event' = 'repair_warranty_ending' and (payload->>'entityId')::int in (${soon}, ${optedOut}, ${far}, ${none})`)];
      expect((await whatsappRepairWarrantyScan(tx, biz)).ending).toBeGreaterThanOrEqual(1);
      let q = await queued();
      expect(q.map((x) => x.id)).toEqual([soon]);
      expect(q[0]!.params[4]).toMatch(/^https:\/\/shop\.example\.test\/t\//);
      // the daily job runs again tomorrow: the same warranty date is not told twice
      await whatsappRepairWarrantyScan(tx, biz);
      expect((await queued()).length).toBe(1);
      // a changed warranty date is told again
      await editWarranty(tx, f.session, editWarrantySchema.parse({ jobId: soon, warrantyUntil: plus(today(), 6) }));
      await whatsappRepairWarrantyScan(tx, biz);
      q = await queued();
      expect(q.length).toBe(2);
      // switched off (the default): nothing is queued
      const off = { ...biz, settings: { ...(biz.settings as object), whatsapp: {} } };
      expect(await whatsappRepairWarrantyScan(tx, off)).toEqual({ ending: 0 });
    });
  });
});
