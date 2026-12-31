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
import { addLine, lineInSchema, deliver, deliverSchema, createJobs, createJobsSchema, editBill, previewBillEdit, editBillSchema, billEditState, billJobId, refundJob, refundSchema, editWarranty, editWarrantySchema, getJob } from "../src/lib/services/repair";

// reads (getJob, list, reports) call getDb(): point it at the test's own rolled-back transaction
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** Edit bill on a delivered job (modules/repair.md §After delivery): lines, discount, stock, money, limits. Rolled back. */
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
  return { bid, L, C, cashId: Number(cash!.id), userId: Number(usr!.id), session, mk, all, customer, product, receive, job, pay, jobs, labour, lineWarranties, tag };
}

type F = Awaited<ReturnType<typeof fixture>>;
const stock = async (tx: Tx, variationId: number) => Number((await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_on_hand), 0)::text as q from stock_levels where variation_id = ${variationId}`))[0]!.q);
let paidJobs = 0; // a product code of its own per job
/** One delivered job: a stock part ×2 at 300, an outside part at 200 (cost 120, 60 days), labour at 200 — 1000, paid in cash. */
async function delivered(tx: Tx, f: F, paid = 1000) {
  const part = await f.product(`Screen${paidJobs++}-`, 300, { cost: 100 });
  await f.receive(part, 10, 100);
  const { ids: [id] } = await f.jobs([{ model: "Edit" }]);
  await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "part", variationId: part.variationId, quantity: 2 }));
  await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "outside", description: "Speaker", unitPrice: 200, cost: 120, warrantyDays: 60 }));
  await f.labour(id!, 200);
  await deliver(tx, f.session, deliverSchema.parse({ jobId: id, payments: paid ? f.pay(paid) : [] }));
  const v = (await getJob(f.session, id!))!;
  const [screen, speaker, work] = v.lines;
  return { id: id!, part, v, screen: screen!, speaker: speaker!, work: work!, billId: v.bill!.id, docNo: v.bill!.docNo };
}
const keep = (l: { lineId: number; quantity: string }, over: Record<string, unknown> = {}) => ({ lineId: l.lineId, quantity: Number(l.quantity), ...over });
const inp = (v: Record<string, unknown>) => editBillSchema.parse(v);

run("repair — Edit bill on a delivered job", () => {
  it("prices, qty, a removed line, a new line and the discount: same number, still delivered, stock and part records follow", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx); const d = await delivered(tx, f);
      expect(await stock(tx, d.part.variationId)).toBe(8);
      const until = plus(today(), 75);
      await editWarranty(tx, f.session, editWarrantySchema.parse({ jobId: d.id, warrantyUntil: plus(today(), 30), parts: [{ lineId: d.speaker.lineId, warrantyUntil: until }] }));
      const [before] = await tx.execute<{ doc_date: string }>(sql`select doc_date::text from documents where id = ${d.billId}`);
      const input = inp({ jobId: d.id, lines: [keep(d.screen, { quantity: 1 }), keep(d.speaker, { unitPrice: 250 })], removed: [d.work.lineId], add: [{ kind: "labour", description: "Right work", unitPrice: 500 }], discountType: "fixed", discountValue: 50, note: "Wrong labour" });
      const p = await previewBillEdit(tx, f.session, input);
      expect(p).toMatchObject({ changed: true, was: "1000.00", total: "1000.00", due: "0.00", over: "0.00" });
      expect(await stock(tx, d.part.variationId)).toBe(8); // the preview saves nothing
      await editBill(tx, f.session, input);
      const v = (await getJob(f.session, d.id))!;
      expect(v.bill).toMatchObject({ id: d.billId, docNo: d.docNo, status: "final" });
      expect(v.job.status).toBe("delivered");
      expect(v.lines.map((l) => [l.name.replace(/\d+-$/, ""), l.kind, Number(l.quantity), Number(l.priceBefore)])).toEqual([["Screen", "part", 1, 300], ["Speaker", "outside", 1, 250], ["Right work", "labour", 1, 500]]);
      expect(v.lines[1]).toMatchObject({ warrantyUntil: until }); // set by hand: kept
      expect(Number(v.lines[1]!.unitCost)).toBe(120);
      expect(v.money).toMatchObject({ total: "1000.00", paid: "1000.00", due: "0.00", discount: "50.00" });
      expect(Number(v.job.discountValue)).toBe(50);
      expect(await stock(tx, d.part.variationId)).toBe(9);
      const [after] = await tx.execute<{ doc_date: string }>(sql`select doc_date::text from documents where id = ${d.billId}`);
      expect(after!.doc_date).toBe(before!.doc_date);
      expect(v.timeline.some((e) => /changed: 1000\.00 → 1000\.00.*removed Board work.*added Right work.*Wrong labour/.test(e.note ?? ""))).toBe(true);
    });
  });

  it("a lower total keeps the extra as advance, or gives it back; a higher one is collected or left due", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await delivered(tx, f);
      const less = (d: Awaited<ReturnType<typeof delivered>>, price: number, more = {}) => inp({ jobId: d.id, lines: [keep(d.screen), keep(d.speaker), keep(d.work, { unitPrice: price })], ...more });
      expect(await previewBillEdit(tx, f.session, less(a, 50))).toMatchObject({ total: "850.00", over: "150.00" });
      expect(await editBill(tx, f.session, less(a, 50))).toMatchObject({ kept: "150.00", refunded: "0.00" });
      expect((await walletBalance(tx, f.C)).toNumber()).toBe(150);
      const C2 = await f.customer("T-Second", "+919000061299"); const f2 = { ...f, jobs: (x: Array<Record<string, unknown>>) => f.jobs(x, 0, C2) } as F;
      const b = await delivered(tx, f2);
      expect(await editBill(tx, f.session, less(b, 0, { giveBack: { paymentMethodId: f.cashId } }))).toMatchObject({ kept: "0.00", refunded: "200.00" });
      expect((await walletBalance(tx, C2)).toNumber()).toBe(0);
      let v = (await getJob(f.session, b.id))!;
      expect(v.money).toMatchObject({ total: "800.00", paid: "800.00", due: "0.00", refunded: "200.00", refundable: "800.00" });
      // up again, after the refund: 300 collected of 400
      const up = inp({ jobId: b.id, lines: v.lines.map((l) => keep(l, l.kind === "labour" ? { unitPrice: 400 } : {})), payments: f.pay(300) });
      expect(await editBill(tx, f.session, up)).toMatchObject({ due: "100.00" });
      v = (await getJob(f.session, b.id))!;
      expect(v.money).toMatchObject({ total: "1200.00", paid: "1100.00", due: "100.00" });
      const noCredit = f.mk(f.all.filter((k) => k !== "sale.credit_sale"));
      await expect(editBill(tx, noCredit, inp({ jobId: b.id, lines: v.lines.map((l) => keep(l, l.kind === "labour" ? { unitPrice: 500 } : {})) }))).rejects.toThrow(/sale\.credit_sale/);
    });
  });

  it("the limits: permissions, the edit window, returns, a stale page, an open job, an empty bill", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx); const d = await delivered(tx, f);
      const all = [keep(d.screen), keep(d.speaker), keep(d.work, { unitPrice: 150 })];
      const without = (...ks: string[]) => f.mk(f.all.filter((k) => !ks.includes(k)));
      await expect(editBill(tx, without("sale.update"), inp({ jobId: d.id, lines: all }))).rejects.toThrow(/sale\.update/);
      await expect(editBill(tx, without("repair.add_parts"), inp({ jobId: d.id, lines: all }))).rejects.toThrow(/repair\.add_parts/);
      await expect(editBill(tx, without("repair.remove_parts"), inp({ jobId: d.id, lines: all.slice(0, 2), removed: [d.work.lineId] }))).rejects.toThrow(/repair\.remove_parts/);
      await expect(editBill(tx, without("repair.discount"), inp({ jobId: d.id, lines: all, discountType: "fixed", discountValue: 5 }))).rejects.toThrow(/repair\.discount/);
      await expect(editBill(tx, without("repair.edit_price"), inp({ jobId: d.id, lines: [keep(d.screen, { unitPrice: 1 }), keep(d.speaker), keep(d.work)] }))).rejects.toThrow(/repair\.edit_price/);
      await expect(editBill(tx, f.session, inp({ jobId: d.id, lines: all.slice(0, 2) }))).rejects.toThrow(/reload the job/);
      await expect(editBill(tx, f.session, inp({ jobId: d.id, removed: [d.screen.lineId, d.speaker.lineId, d.work.lineId] }))).rejects.toThrow(/at least one line/);
      await expect(editBill(tx, f.session, inp({ jobId: d.id, lines: [keep(d.screen), keep(d.speaker), keep(d.work)] }))).rejects.toThrow(/Nothing was changed/);
      const { ids: [open] } = await f.jobs([{ model: "Open" }]);
      await expect(editBill(tx, f.session, inp({ jobId: open }))).rejects.toThrow(/Only a delivered job/);
      expect(await billEditState(f.session, await f.job(d.id))).toEqual({ can: true, why: null });
      expect(await billEditState(without("sale.update"), await f.job(d.id))).toEqual({ can: false, why: null });
      expect(await billJobId(f.session, d.billId)).toBe(d.id);
      // the window: Settings › Business "Edit / delete bills for (days)"
      await tx.execute(sql`update documents set finalised_at = now() - interval '40 days' where id = ${d.billId}`);
      const windowed = { ...f.session, business: { ...f.session.business!, transactionEditDays: 30 } } as Session;
      expect((await billEditState(windowed, await f.job(d.id))).why).toMatch(/Locked: bills can be edited for 30 days/);
      await expect(editBill(tx, windowed, inp({ jobId: d.id, lines: all }))).rejects.toThrow(/for 30 days/);
      await tx.execute(sql`update documents set finalised_at = now() where id = ${d.billId}`);
      await refundJob(tx, f.session, refundSchema.parse({ jobId: d.id, amount: 10, paymentMethodId: f.cashId }));
      expect((await billEditState(f.session, await f.job(d.id))).why).toMatch(/return or refund/);
      await expect(editBill(tx, f.session, inp({ jobId: d.id, lines: all }))).rejects.toThrow(/has returns/);
    });
  });
});
