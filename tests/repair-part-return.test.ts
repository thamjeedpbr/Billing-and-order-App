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
import {
  addLine, lineInSchema, deliver, deliverSchema, changeStatus, createJobs, createJobsSchema, reopen, removeLine, removeLineSchema, takeBackPart, takeBackSchema, getJob, billEditState,
} from "../src/lib/services/repair";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";

// reads (getJob, list, reports) call getDb(): point it at the test's own rolled-back transaction
const h = vi.hoisted(() => ({ tx: null as unknown }));
// this test makes its own session
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** Old parts taken back on a warranty job, and faulty parts taken off an open one: stock, serials, adjustments. Rolled back. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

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
  return { bid, L, C, cashId: Number(cash!.id), userId: Number(usr!.id), session, mk, all, customer, product, receive, job, pay, jobs, labour, tag };
}

run("repair — parts taken back and faulty parts", () => {
  const stock = async (tx: Tx, variationId: number, L: number) => Number((await tx.execute<{ q: string }>(sql`select coalesce((select qty_on_hand from stock_levels where variation_id = ${variationId} and location_id = ${L}), 0)::text as q`))[0]!.q);

  it("a fitted part comes back good or defective, once only", { timeout: 90000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const battery = await f.product("T-Battery", 500, { cost: 200 });
      await f.receive(battery, 5, 200);
      const first = { id: (await f.jobs([{ deviceType: "mobile", brand: "X", model: "Y" }])).ids[0]! };
      await addLine(tx, f.session, lineInSchema.parse({ jobId: first.id, kind: "part", variationId: battery.variationId, quantity: 2 }));
      for (const to of ["in_progress", "ready"] as const) await changeStatus(tx, f.session, { jobId: first.id, to });
      await deliver(tx, f.session, deliverSchema.parse({ jobId: first.id, payments: f.pay(1000), warrantyDays: 30 }));
      expect(await stock(tx, battery.variationId, f.L)).toBe(3);

      const again = await reopen(tx, f.session, { jobId: first.id });
      const old = (await getJob(f.session, again.id))!.oldParts;
      expect(old).toHaveLength(1);
      expect(old[0]).toMatchObject({ left: 2, jobId: first.id });
      const lineId = old[0]!.lineId;
      const back = (condition: "good" | "defective", quantity = 1) => takeBackPart(tx, f.session, takeBackSchema.parse({ jobId: again.id, lineId, quantity, condition }));

      await expect(back("good", 3)).rejects.toThrow(/Only 2/);
      expect((await back("good")).writeOff).toBeNull();
      expect(await stock(tx, battery.variationId, f.L)).toBe(4);
      expect((await back("defective")).writeOff).toBeTruthy();
      expect(await stock(tx, battery.variationId, f.L)).toBe(4);
      await expect(back("good")).rejects.toThrow(/already taken back/);
      // neither a sales return nor Edit bill may put the same units into stock again
      const saleId = (await f.job(first.id)).saleDocumentId!;
      await expect(createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId, docDate: today(), lines: [{ lineId, quantity: 1 }] }))).rejects.toThrow(/only 0/);
      expect((await billEditState(f.session, await f.job(first.id))).can).toBe(false);
    });
  });

  it("a serialised part keeps its serial: back in stock, or written off", { timeout: 90000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const screen = await f.product("T-Screen", 900, { cost: 400 });
      await tx.execute(sql`update products set enable_serial_numbers = true where id = ${screen.productId}`);
      const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"s" + f.tag}, ${f.bid}, ${f.L}, 'purchase', 'received', now(), ${f.userId}) returning id`);
      const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${screen.productId}, ${screen.variationId}, 2) returning id`);
      const A = `SCRA${f.tag}`, B = `SCRB${f.tag}`;
      await receiveStock(tx, { businessId: f.bid, locationId: f.L, variationId: screen.variationId, productId: screen.productId, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: f.userId, type: "purchase", qty: 2, unitCost: 400, serials: [{ number: A }, { number: B }] });
      const status = async (n: string) => (await tx.execute<{ status: string }>(sql`select status from product_serials where business_id = ${f.bid} and serial_number = ${n}`))[0]!.status;
      const fit = async (jobId: number, serial: string) => addLine(tx, f.session, lineInSchema.parse({ jobId, kind: "part", variationId: screen.variationId, quantity: 1, serial }));

      const first = { id: (await f.jobs([{ deviceType: "mobile", brand: "X", model: "Y" }])).ids[0]! };
      await fit(first.id, A);
      for (const to of ["in_progress", "ready"] as const) await changeStatus(tx, f.session, { jobId: first.id, to });
      await deliver(tx, f.session, deliverSchema.parse({ jobId: first.id, payments: f.pay(900), warrantyDays: 30 }));
      expect(await status(A)).toBe("sold");

      const again = await reopen(tx, f.session, { jobId: first.id });
      const [old] = (await getJob(f.session, again.id))!.oldParts;
      expect(old!.serials).toEqual([A.toUpperCase()]);
      await takeBackPart(tx, f.session, takeBackSchema.parse({ jobId: again.id, lineId: old!.lineId, serial: A.toUpperCase(), condition: "defective" }));
      expect(await status(A)).not.toMatch(/sold|in_stock/);
      expect(await stock(tx, screen.variationId, f.L)).toBe(1);

      // the replacement is faulty too, before the job is delivered: taken off and written off
      await fit(again.id, B);
      const line = (await getJob(f.session, again.id))!.lines.find((x) => x.kind === "part")!;
      const removed = await removeLine(tx, f.session, removeLineSchema.parse({ jobId: again.id, lineId: line.lineId, defective: true }));
      expect(removed.writeOff).toBeTruthy();
      expect(await status(B)).not.toBe("in_stock");
      expect(await stock(tx, screen.variationId, f.L)).toBe(0);
    });
  });
});

run("repair — a line not covered by the warranty", () => {
  it("takes the normal price on a warranty job", { timeout: 90000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const battery = await f.product("T-Cell", 800, { cost: 300 });
      await f.receive(battery, 5, 300);
      const first = { id: (await f.jobs([{ deviceType: "mobile", brand: "X", model: "Y" }])).ids[0]! };
      await f.labour(first.id, 100);
      for (const to of ["in_progress", "ready"] as const) await changeStatus(tx, f.session, { jobId: first.id, to });
      await deliver(tx, f.session, deliverSchema.parse({ jobId: first.id, payments: f.pay(100), warrantyDays: 30 }));
      const again = await reopen(tx, f.session, { jobId: first.id });
      // without the permission to edit prices: the tick alone decides
      const staff = f.mk(f.all.filter((p) => p !== "repair.edit_price"));
      for (const notCovered of [false, true]) await addLine(tx, staff, lineInSchema.parse({ jobId: again.id, kind: "part", variationId: battery.variationId, notCovered }));
      const prices = (await getJob(f.session, again.id))!.lines.map((l) => Number(l.unitPrice));
      expect(prices).toEqual([300, 800]);
    });
  });
});
