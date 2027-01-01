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
  cancelOptionsTx, cancelRentalTx, cancelSchema, confirmRentalTx, handOverSchema, handOverTx, lockRental, saveRentalSchema, saveRentalTx, settleSchema, settleTx,
  takeBackSchema, takeBackTx,
} from "../src/lib/services/rental";
import { contactIdSchema, owedTx, refundRentalTx, refundSchema, rentalLedgerTx, saveContactIdTx, windowPricesTx } from "../src/lib/services/rental-desk";
import { swapImpactTx } from "../src/lib/services/rental-extras";
import { listRentalsTx } from "../src/lib/services/rental-queries";
import { ruleSchema, saveRule } from "../src/lib/services/commissions";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { parsePrefill, prefillHref } from "../src/lib/rental-prefill";
import { breakdownText, durationText } from "../src/lib/services/rental-pricing";

// anything that reads through getDb() uses the test's own rolled-back transaction
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * Rental, round 2 (modules/rental.md §Booking desk, §Payment ledger, §Customer ID, §Cancel): the desk's window price,
 * the New rental prefill, list filters, the money ledger and refund, a commission agent on a rental, the used-only
 * commission rule, the ID-verified confirm rule, cancel charge options and the swap warning. Pure tests always run; the
 * DB ones in rolled-back transactions against TEST_DATABASE_URL.
 */
const H = 3600000;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const hoursFromNow = (h: number) => new Date(Date.now() + h * H);

describe("rental prefill + labels (pure)", () => {
  it("parses the New rental prefill from the URL and builds it back", () => {
    const p = parsePrefill({ start: "2026-11-14T09:00", end: "2026-11-15T10:30", loc: "3", items: "12,15x2,18:55,15x1,18:55,bad,0" });
    expect(p).toEqual({ start: "2026-11-14T09:00", end: "2026-11-15T10:30", locationId: 3, items: [{ productId: 12, qty: 1, serialId: null }, { productId: 15, qty: 3, serialId: null }, { productId: 18, qty: 1, serialId: 55 }] });
    // a plain date: start 09:00, end 20:00; an end not after the start is dropped; no start = no dates
    expect(parsePrefill({ start: "2026-11-14", end: "2026-11-14" })).toMatchObject({ start: "2026-11-14T09:00", end: "2026-11-14T20:00" });
    expect(parsePrefill({ start: "2026-11-14T10:00", end: "2026-11-14T09:00" })).toMatchObject({ start: "2026-11-14T10:00", end: null });
    expect(parsePrefill({ end: "2026-11-14T10:00", items: "7" })).toMatchObject({ start: null, end: null, locationId: null, items: [{ productId: 7, qty: 1, serialId: null }] });
    const href = prefillHref({ start: "2026-11-14T09:00", end: "2026-11-15T09:00", locationId: 3, items: [{ productId: 15, qty: 2, serialId: null }, { productId: 18, qty: 1, serialId: 55 }, { productId: 12, qty: 1, serialId: null }] });
    expect(href).toBe("/rentals/new?start=2026-11-14T09%3A00&end=2026-11-15T09%3A00&loc=3&items=15x2%2C18%3A55%2C12");
    expect(parsePrefill(Object.fromEntries(new URLSearchParams(href.split("?")[1])))).toMatchObject({ locationId: 3, items: [{ productId: 15, qty: 2 }, { productId: 18, serialId: 55 }, { productId: 12, qty: 1 }] });
  });

  it("per-line breakdown and duration text", () => {
    const money = (v: string) => `₹${Number(v)}`;
    expect(breakdownText([{ tier: "day", hours: 24, units: 2, unitPrice: "500" }, { tier: "custom", hours: 6, units: 1, unitPrice: "150" }], money)).toBe("2 × day @ ₹500 + 1 × 6 h block @ ₹150");
    expect(durationText("2026-11-01T10:00:00Z", "2026-11-04T14:00:00Z")).toBe("3d 4h");
    expect(durationText("2026-11-01T10:00:00Z", "2026-11-03T10:00:00Z")).toBe("2d");
    expect(durationText("2026-11-01T10:00:00Z", "2026-11-01T10:20:00Z")).toBe("1h");
  });
});

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx); await expectContactBooks(tx);
    throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx, o: { rental?: Record<string, unknown>; commissions?: boolean } = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const [fleet] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name, is_rental_fleet) values (${bid}, ${"R2" + Math.floor(Math.random() * 1e6)}, 'Rental fleet 2', true) returning id`);
  const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const tag = Math.floor(Math.random() * 1e8);
  const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${"R2-Renter " + tag}, '+919000077777') returning id`);
  const L = Number(loc!.id), F = Number(fleet!.id), C = Number(cust!.id), U = Number(user.id), CASH = Number(cash!.id);
  const all = new Set(PERMISSIONS.map((p) => p.key));
  const session = {
    user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L },
    business: {
      ...business, enabledModules: { ...(business.enabledModules ?? {}), rental: true, commissions: !!o.commissions },
      settings: { ...(business.settings ?? {}), rental: { graceMinutes: 30, ...(o.rental ?? {}) }, commissions: { agentMode: "selected_user" } },
    },
    permissions: all, denied: new Set<string>(), locationIds: [L, F],
  } as unknown as Session;
  const product = async (name: string, tracking: "unit" | "bulk", rates: Array<{ tier: string; hours: number; price: number }>, extra: { barcode?: string; deposit?: number } = {}) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, enable_serial_numbers, is_rentable, rental_tracking, rental_deposit)
      values (${bid}, ${name}, ${name + tag}, ${unit!.id}, ${tracking === "unit"}, true, ${tracking}, ${extra.deposit ?? 0}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, barcode) values (${bid}, ${p!.id}, ${name + "-v" + tag}, ${extra.barcode ?? null}) returning id`);
    for (const r of rates) await tx.execute(sql`insert into rental_rates (business_id, product_id, tier, hours, price) values (${bid}, ${p!.id}, ${r.tier}, ${r.hours}, ${r.price})`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  const receive = async (pv: { productId: number; variationId: number }, qty: number, serials?: string[], at = F) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"p" + Math.random()}, ${bid}, ${at}, 'purchase', 'received', now(), ${U}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${pv.productId}, ${pv.variationId}, ${qty}) returning id`);
    await receiveStock(tx, { businessId: bid, locationId: at, variationId: pv.variationId, productId: pv.productId, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: U, type: "purchase", qty, unitCost: 100, serials: serials?.map((n) => ({ number: n })) });
  };
  const save = (x: { startAt: Date; endAt: Date; lines: unknown[]; commissionAgentId?: number | null }, s: Session = session) =>
    saveRentalTx(tx, s, saveRentalSchema.parse({ contactId: C, locationId: F, startAt: x.startAt, endAt: x.endAt, lines: x.lines, commissionAgentId: x.commissionAgentId ?? null }));
  const book = async (x: Parameters<typeof save>[0]) => { const r = await save(x); await confirmRentalTx(tx, session, r.id); return r; };
  const outIds = async (rentalId: number) => (await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${rentalId} and status = 'out' order by id`)).map((r) => Number(r.id));
  const doc = async (rentalId: number) => (await tx.execute<{ id: number; grand_total: string; paid_total: string; status: string; agent: number | null }>(sql`
    select d.id::int, d.grand_total::text, d.paid_total::text, d.status, d.commission_agent_id::int agent from documents d join rental_orders r on r.sale_document_id = d.id where r.id = ${rentalId}`))[0]!;
  const money = (amount: number) => ({ paymentMethodId: CASH, amount });
  return { bid, L, F, C, U, CASH, session, product, receive, save, book, outIds, doc, money, tag };
}

run("rental round 2 (DB)", () => {
  it("availability desk: the window price per item from its tier rates; search by name / barcode", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const cam = await f.product("R2-Camera", "unit", [{ tier: "hour", hours: 1, price: 100 }, { tier: "day", hours: 24, price: 500 }], { barcode: `BC${f.tag}`, deposit: 2000 });
      await f.receive(cam, 2, [`CAM${f.tag}a`, `CAM${f.tag}b`]);
      const tent = await f.product("R2-Tent", "bulk", [{ tier: "day", hours: 24, price: 300 }]);
      await f.receive(tent, 5);
      const start = hoursFromNow(48), end = new Date(start.getTime() + 26 * H);
      const rows = await windowPricesTx(tx, f.session, { locationId: f.F, start, end });
      const c = rows.find((r) => r.productId === cam.productId)!;
      expect(c.price).toBe("700.00");          // 26 h = 1 day + 2 hours (cheaper than 2 days)
      expect(c.label).toBe("1 day + 2 hours");
      expect(c.deposit).toBe("2000.00");
      expect(c.free).toBe(2);
      expect(c.rates.map((x) => x.tier)).toEqual(["hour", "day"]);
      expect(rows.find((r) => r.productId === tent.productId)!.price).toBe("600.00"); // 26 h of a day-only item = 2 days
      // a booking takes a unit out of the free count for that window
      await f.book({ startAt: start, endAt: end, lines: [{ productId: cam.productId, qty: 1 }] });
      expect((await windowPricesTx(tx, f.session, { locationId: f.F, start, end })).find((r) => r.productId === cam.productId)!.free).toBe(1);
      expect((await windowPricesTx(tx, f.session, { locationId: f.F, start, end, q: `BC${f.tag}` })).map((r) => r.productId)).toEqual([cam.productId]);
      expect((await windowPricesTx(tx, f.session, { locationId: f.F, start, end, q: "R2-Tent" })).map((r) => r.productId)).toEqual([tent.productId]);
    });
  });

  it("rentals list filters: only with money due, booking-window date range, customer", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const tent = await f.product("R2-TentL", "bulk", [{ tier: "day", hours: 24, price: 400 }]);
      await f.receive(tent, 5);
      // A: out and back, billed with nothing paid → money due
      const a = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(22), lines: [{ productId: tent.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: a.id }));
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: a.id, items: (await f.outIds(a.id)).map((bookingId) => ({ bookingId })) }));
      await settleTx(tx, f.session, settleSchema.parse({ id: a.id }));
      expect(Number((await f.doc(a.id)).grand_total)).toBeGreaterThan(0);
      // B: a quote ten days out
      const b = await f.save({ startAt: hoursFromNow(240), endAt: hoursFromNow(264), lines: [{ productId: tent.productId, qty: 1 }] });
      const ids = async (filters: Parameters<typeof listRentalsTx>[2]["filters"]) => (await listRentalsTx(tx, f.session, { tab: "all", page: 1, pageSize: 200, filters })).rows.map((r) => r.id);
      const due = await ids({ due: true, customer: String(f.C) });
      expect(due).toContain(a.id);
      expect(due).not.toContain(b.id);
      const rowA = (await listRentalsTx(tx, f.session, { tab: "all", page: 1, pageSize: 200, filters: { customer: String(f.C) } })).rows.find((r) => r.id === a.id)!;
      expect(Number(rowA.due)).toBe(Number((await f.doc(a.id)).grand_total));
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: f.session.business!.timeZone }).format(hoursFromNow(250));
      const ranged = await ids({ from: day, to: day, customer: String(f.C) });
      expect(ranged).toContain(b.id);
      expect(ranged).not.toContain(a.id);
      expect(await ids({ from: today(), to: today(), customer: String(f.C) })).toContain(a.id);
      expect(await ids({ customer: "nobody-matches-this" })).toEqual([]);
      expect(await ids({ customer: String(f.C), min: 100000 })).toEqual([]);
    });
  });

  it("payment ledger lists advance, deposit, bill payments; refund pays back what we owe (cash and wallet)", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const tent = await f.product("R2-TentM", "bulk", [{ tier: "day", hours: 24, price: 500 }]);
      await f.receive(tent, 5);
      const r = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(22), lines: [{ productId: tent.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id, advance: f.money(800), deposit: f.money(300) }));
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: (await f.outIds(r.id)).map((bookingId) => ({ bookingId })) }));
      await settleTx(tx, f.session, settleSchema.parse({ id: r.id }));
      const bill = await f.doc(r.id);
      expect(bill.status).toBe("final");
      const total = Number(bill.grand_total);
      const ledger = await rentalLedgerTx(tx, f.bid, await lockRental(tx, f.session, r.id));
      const kinds = ledger.map((l) => l.kind);
      expect(kinds).toContain("advance");
      expect(kinds).toContain("deposit");
      expect(kinds).toContain("advance_used");
      expect(ledger.find((l) => l.kind === "advance")!.amount).toBe("800.00");
      expect(ledger.find((l) => l.kind === "advance")!.method).not.toBeNull();
      const owed = await owedTx(tx, f.bid, await lockRental(tx, f.session, r.id));
      expect(Number(owed.advance)).toBeCloseTo(800 - total, 2);
      expect(owed.deposit).toBe("300.00");
      // part of it back in cash, the rest kept in the customer's wallet
      await refundRentalTx(tx, f.session, refundSchema.parse({ id: r.id, to: "cash", amount: 300, paymentMethodId: f.CASH }));
      const mid = await owedTx(tx, f.bid, await lockRental(tx, f.session, r.id));
      expect(mid.deposit).toBe("0.00");
      expect(Number(mid.advance)).toBeCloseTo(800 - total, 2);
      await refundRentalTx(tx, f.session, refundSchema.parse({ id: r.id, to: "wallet" }));
      expect((await owedTx(tx, f.bid, await lockRental(tx, f.session, r.id))).total).toBe("0.00");
      const after = (await rentalLedgerTx(tx, f.bid, await lockRental(tx, f.session, r.id))).map((l) => l.kind);
      expect(after).toContain("deposit_refund");
      expect(after).toContain("to_wallet");
      await expect(refundRentalTx(tx, f.session, refundSchema.parse({ id: r.id, to: "cash", paymentMethodId: f.CASH }))).rejects.toThrow();
      const [st] = await tx.execute<{ status: string }>(sql`select status from rental_orders where id = ${r.id}`);
      expect(st!.status).toBe("closed");
    });
  });

  it("a commission agent on a rental is stored, copied to the bill and earns on it", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { commissions: true });
      const [ag] = await tx.execute<{ id: number }>(sql`insert into users (business_id, auth_user_id, username, first_name, is_active) values (${f.bid}, gen_random_uuid(), ${"agent" + f.tag}, 'Agent R2', true) returning id::int`);
      const A = Number(ag!.id);
      await saveRule(tx, f.session, ruleSchema.parse({ userId: A, module: "rental", basis: "bill_total", rateType: "percentage", rate: 10 }));
      const tent = await f.product("R2-TentC", "bulk", [{ tier: "day", hours: 24, price: 500 }]);
      await f.receive(tent, 5);
      const r = await f.save({ startAt: hoursFromNow(-2), endAt: hoursFromNow(22), lines: [{ productId: tent.productId, qty: 1 }], commissionAgentId: A });
      const [ro] = await tx.execute<{ agent: number | null }>(sql`select commission_agent_id::int agent from rental_orders where id = ${r.id}`);
      expect(Number(ro!.agent)).toBe(A);
      await confirmRentalTx(tx, f.session, r.id);
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: (await f.outIds(r.id)).map((bookingId) => ({ bookingId })) }));
      await settleTx(tx, f.session, settleSchema.parse({ id: r.id, payments: [{ paymentMethodId: f.CASH, amount: 500 }] }));
      const bill = await f.doc(r.id);
      expect(bill.status).toBe("final");
      expect(Number(bill.agent)).toBe(A);
      const e = await tx.execute<{ user_id: number; amount: string }>(sql`select user_id::int, amount::text from commission_entries where source_type = 'document' and source_id = ${bill.id}`);
      expect(e.map((x) => Number(x.user_id))).toEqual([A]);
      expect(Number(e[0]!.amount)).toBeGreaterThan(0);
      // the biller earns nothing on it (no rental rule for them, and the agent took the bill)
      expect(e.some((x) => Number(x.user_id) === f.U)).toBe(false);
    });
  });

  it("a used-only sales rule earns on the second-hand items of a bill only", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { commissions: true });
      const mk = async (name: string, used: boolean) => {
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, is_used) select ${f.bid}, ${name}, ${name + f.tag}, id, ${used} from units where business_id = ${f.bid} limit 1 returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${f.bid}, ${p!.id}, ${name + f.tag}, 100, 100) returning id`);
        const pv = { productId: Number(p!.id), variationId: Number(v!.id) };
        await f.receive(pv, 10, undefined, f.L);
        return pv;
      };
      const usedPhone = await mk("R2-UsedPhone", true), newCase = await mk("R2-NewCase", false);
      expect(() => ruleSchema.parse({ userId: f.U, module: "repair", basis: "labour", rate: 5, usedOnly: true })).toThrow(/Only a sales rule/);
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "sale", basis: "order_total", rateType: "percentage", rate: 10, usedOnly: true }));
      const sale = await saveSaleTx(tx, f.session, saleSchema.parse({ status: "final", subType: "invoice", contactId: f.C, locationId: f.L,
        lines: [{ variationId: usedPhone.variationId, quantity: 1, unitPrice: 100 }, { variationId: newCase.variationId, quantity: 2, unitPrice: 100 }], payments: [{ paymentMethodId: f.CASH, accountId: null, amount: 300 }] }));
      const e = await tx.execute<{ amount: string; base: string }>(sql`select amount::text, base_amount::text base from commission_entries where source_type = 'document' and source_id = ${sale.id}`);
      expect(e).toHaveLength(1);
      expect(Number(e[0]!.base)).toBe(100);   // only the used phone
      expect(Number(e[0]!.amount)).toBe(10);
      // a normal sales rule sits beside it (saving one does not stop the other)
      await saveRule(tx, f.session, ruleSchema.parse({ userId: f.U, module: "sale", basis: "order_total", rateType: "percentage", rate: 5 }));
      const active = await tx.execute<{ n: number }>(sql`select count(*)::int n from commission_rules where user_id = ${f.U} and module = 'sale' and is_active`);
      expect(Number(active[0]!.n)).toBe(2);
      const sale2 = await saveSaleTx(tx, f.session, saleSchema.parse({ status: "final", subType: "invoice", contactId: f.C, locationId: f.L,
        lines: [{ variationId: usedPhone.variationId, quantity: 1, unitPrice: 100 }, { variationId: newCase.variationId, quantity: 2, unitPrice: 100 }], payments: [{ paymentMethodId: f.CASH, accountId: null, amount: 300 }] }));
      const [sum] = await tx.execute<{ v: string }>(sql`select coalesce(sum(amount), 0)::text v from commission_entries where source_type = 'document' and source_id = ${sale2.id}`);
      expect(Number(sum!.v)).toBe(25); // 10 % of 100 (used) + 5 % of 300 (all)
    });
  });

  it("'Confirm only when the customer's ID is verified' blocks Confirm until the ID is checked", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { rental: { idVerifiedRequired: true } });
      const tent = await f.product("R2-TentI", "bulk", [{ tier: "day", hours: 24, price: 300 }]);
      await f.receive(tent, 3);
      const r = await f.save({ startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: tent.productId, qty: 1 }] });
      await expect(confirmRentalTx(tx, f.session, r.id)).rejects.toThrow(/ID/);
      // a number without the tick is not enough
      await saveContactIdTx(tx, f.session, contactIdSchema.parse({ contactId: f.C, idType: "aadhaar", idNumber: "1234 5678 9012", verified: false }));
      await expect(confirmRentalTx(tx, f.session, r.id)).rejects.toThrow(/ID/);
      await expect(saveContactIdTx(tx, f.session, contactIdSchema.parse({ contactId: f.C, verified: true }))).rejects.toThrow(/type and number/);
      await saveContactIdTx(tx, f.session, contactIdSchema.parse({ contactId: f.C, idType: "aadhaar", idNumber: "1234 5678 9012", verified: true }));
      const [c] = await tx.execute<{ at: string | null; by: number | null }>(sql`select id_verified_at::text at, id_verified_by::int by from contacts where id = ${f.C}`);
      expect(c!.at).not.toBeNull();
      expect(Number(c!.by)).toBe(f.U);
      await confirmRentalTx(tx, f.session, r.id);
      const [st] = await tx.execute<{ status: string }>(sql`select status from rental_orders where id = ${r.id}`);
      expect(st!.status).toBe("confirmed");
      // off (the default): no check
      await saveContactIdTx(tx, f.session, contactIdSchema.parse({ contactId: f.C, idType: null, idNumber: null }));
      const off = { ...f.session, business: { ...f.session.business!, settings: { ...f.session.business!.settings, rental: { graceMinutes: 30 } } } } as Session;
      const r2 = await f.save({ startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: tent.productId, qty: 1 }] }, off);
      await expect(confirmRentalTx(tx, f.session, r2.id)).rejects.toThrow(/ID/);
      await expect(confirmRentalTx(tx, off, r2.id)).resolves.toBeTruthy();
    });
  });

  it("cancel options: nothing / fixed fee before hand over; time used or the full charge after", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { rental: { cancellationFee: 150 } });
      const tent = await f.product("R2-TentX", "bulk", [{ tier: "hour", hours: 1, price: 50 }, { tier: "day", hours: 24, price: 500 }]);
      await f.receive(tent, 10);
      // a booking not handed over: fee or nothing; time used is refused
      const a = await f.book({ startAt: hoursFromNow(24), endAt: hoursFromNow(120), lines: [{ productId: tent.productId, qty: 1 }] });
      const oa = await cancelOptionsTx(tx, f.session, await lockRental(tx, f.session, a.id));
      expect(oa).toMatchObject({ started: false, fee: "150.00", used: null, full: null });
      await expect(cancelRentalTx(tx, f.session, cancelSchema.parse({ id: a.id, reason: "x", charge: "used" }))).rejects.toThrow(/Nothing was handed over/);
      const ca = await cancelRentalTx(tx, f.session, cancelSchema.parse({ id: a.id, reason: "changed plans", charge: "fee", fee: 150 }));
      expect(ca).toMatchObject({ charge: "fee", billed: "150.00" });
      const b0 = await f.book({ startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: tent.productId, qty: 1 }] });
      expect(await cancelRentalTx(tx, f.session, cancelSchema.parse({ id: b0.id, reason: "no show", charge: "none" }))).toMatchObject({ charge: "none", billed: "0.00" });
      // handed over for 3 days, back after ~2 hours: time used = 2 hours; full = 3 days
      const mk = async () => {
        const r = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(70), lines: [{ productId: tent.productId, qty: 1 }] });
        await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
        await tx.execute(sql`update rental_bookings set handed_over_at = ${hoursFromNow(-2).toISOString()}::timestamptz where rental_id = ${r.id}`);
        await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: (await f.outIds(r.id)).map((bookingId) => ({ bookingId, returnedAt: new Date() })) }));
        return r;
      };
      const u = await mk();
      const ou = await cancelOptionsTx(tx, f.session, await lockRental(tx, f.session, u.id));
      expect(ou.started).toBe(true);
      expect(Number(ou.used)).toBe(100);   // 2 hours @ 50
      expect(Number(ou.full)).toBe(1500);  // 3 days @ 500
      const cu = await cancelRentalTx(tx, f.session, cancelSchema.parse({ id: u.id, reason: "came back early", charge: "used" }));
      expect(cu).toMatchObject({ charge: "used", billed: "100.00" });
      expect(await f.doc(u.id)).toMatchObject({ status: "final", grand_total: "100.0000" });
      const full = await mk();
      const cf = await cancelRentalTx(tx, f.session, cancelSchema.parse({ id: full.id, reason: "keep it all", charge: "full" }));
      expect(cf.billed).toBe("1500.00");
    });
  });

  it("swap warning: a damaged / maintenance unit lists its future bookings on other rentals", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const cam = await f.product("R2-CamS", "unit", [{ tier: "day", hours: 24, price: 500 }]);
      await f.receive(cam, 1, [`CS${f.tag}`]);
      const [serial] = await tx.execute<{ id: number }>(sql`select id::int from product_serials where product_id = ${cam.productId}`);
      const S = Number(serial!.id);
      const now = await f.book({ startAt: hoursFromNow(1), endAt: hoursFromNow(24), lines: [{ productId: cam.productId, qty: 1, serialId: S }] });
      const later = await f.book({ startAt: hoursFromNow(72), endAt: hoursFromNow(96), lines: [{ productId: cam.productId, qty: 1, serialId: S }] });
      const past = await f.book({ startAt: hoursFromNow(30), endAt: hoursFromNow(40), lines: [{ productId: cam.productId, qty: 1, serialId: S }] });
      const impact = await swapImpactTx(tx, f.session, now.id, S);
      expect(impact.map((x) => x.rentalId).sort()).toEqual([later.id, past.id].sort());
      expect(impact.every((x) => x.rentalId !== now.id)).toBe(true);
      // a cancelled booking is not affected
      await cancelRentalTx(tx, f.session, cancelSchema.parse({ id: later.id, reason: "x" }));
      expect((await swapImpactTx(tx, f.session, now.id, S)).map((x) => x.rentalId)).toEqual([past.id]);
    });
  });
});
