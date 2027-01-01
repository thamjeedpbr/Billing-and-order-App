import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, type Tx } from "../src/lib/services/stock";
import { cheapestCover, coverLabel, extraTimeOptions, forcedCover, manualCover, sameTierExtension, quoteLine } from "../src/lib/services/rental-pricing";
import {
  adjustRentalTx, adjustSchema, confirmRentalTx, extendSchema, extendTx, handOverSchema, handOverTx, quoteSchema, quoteTx, ratesSchema, saveRatesTx,
  saveRentalSchema, saveRentalTx, settleSchema, settleTx, takeBackSchema, takeBackTx,
} from "../src/lib/services/rental";
import { availabilityTx } from "../src/lib/services/rental-queries";
import { rentalReportTx } from "../src/lib/services/rental-reports";

/**
 * Rental parity with Quikpair (custom tier, rental tax, discount after hand over, delivery times, availability board,
 * per-unit utilisation, late / extension options, forced tier / typed breakdown). Pure solver tests run always; the DB
 * ones in a rolled-back transaction against TEST_DATABASE_URL.
 */
const H = 3600000;
const T0 = new Date("2026-03-01T10:00:00Z");
const at = (h: number) => new Date(T0.getTime() + h * H);

describe("rental pricing — custom tier, forced tier, typed breakdown, extra time", () => {
  const rates = [{ tier: "day", hours: 24, price: 500 }, { tier: "custom", hours: 6, price: 150 }];

  it("a custom tier with its own hours is used by the cheapest-cover solver", () => {
    expect(cheapestCover(rates, 4).total).toBe("150.00");                 // 4 h → one 6 h block, not a day
    const c = cheapestCover(rates, 30);                                    // 30 h → 1 day + one 6 h block
    expect(c.total).toBe("650.00");
    expect(c.label).toBe("1 day + 1 × 6 h block");
    expect(cheapestCover(rates, 20).total).toBe("500.00");                 // 4 blocks (600) cost more than the day
    // a two-day custom block beats two days
    const two = cheapestCover([...rates, { tier: "custom", hours: 48, price: 800 }], 48);
    expect(two.total).toBe("800.00");
    expect(coverLabel(two.parts)).toBe("1 × 2 day block");
    // two custom tiers of different lengths sit side by side
    expect(cheapestCover([...rates, { tier: "custom", hours: 3, price: 90 }], 9).total).toBe("240.00"); // 6 h + 3 h
  });

  it("forced tier and a typed breakdown", () => {
    const r = [{ tier: "day", hours: 24, price: 500, insurancePrice: 50 }, { tier: "week", hours: 168, price: 2500, insurancePrice: 200 }];
    const f = forcedCover(r, 5 * 24, { tier: "week" });
    expect(f.total).toBe("2500.00");
    expect(f.insurance).toBe("200.00");
    expect(forcedCover(r, 10 * 24, { tier: "week" }).total).toBe("5000.00"); // 2 weeks cover 10 days
    expect(() => forcedCover(r, 24, { tier: "month" })).toThrow(/No month rate/);
    const m = manualCover(r, [{ tier: "day", hours: 24, units: 3, unitPrice: 450 }], 72);
    expect(m.total).toBe("1350.00");
    expect(m.insurance).toBe("150.00");
    const q = quoteLine({ rates: r, start: at(0), end: at(72), qty: 2, insurance: true, forceTier: { tier: "week" } });
    expect(q.rent).toBe("5000.00");
    expect(q.insurance).toBe("400.00");
  });

  it("extension options: the same tier repeated vs the cheapest re-quote", () => {
    const r = [{ tier: "day", hours: 24, price: 500 }, { tier: "week", hours: 168, price: 2500 }];
    // 6 days was charged as one week (cheaper than 6 days); 2 more days:
    const line = { start: at(0), parts: cheapestCover(r, 144).parts };
    expect(line.parts[0]!.tier).toBe("week");
    const o = extraTimeOptions(r, line, 48, at(192), 1);
    expect(o.sameTier.amount).toBe("1000.00"); // 2 more days (cheaper than another week)
    expect(o.requote.amount).toBe("500.00");   // 8 days = 1 week + 1 day = 3000, less the 2500 charged
    expect(extraTimeOptions(r, line, 48, at(192), 3).requote.amount).toBe("1500.00");
    // same tier keeps the price the customer was quoted, whole main-tier units first
    const s = sameTierExtension(r, [{ tier: "week", hours: 168, units: 1, unitPrice: "2000.00" }], 170);
    expect(s.total).toBe("2500.00"); // 1 week at 2000 + 2 h covered by one day (500 < 2000)
    expect(s.parts.map((p) => p.tier)).toEqual(["week", "day"]);
  });
});

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx); await expectContactBooks(tx);
    throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const [fleet] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name, is_rental_fleet) values (${bid}, ${"RP" + Math.floor(Math.random() * 1e6)}, 'Rental fleet P', true) returning id`);
  const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'P-Renter', '9000066666') returning id`);
  const L = Number(loc!.id), F = Number(fleet!.id), C = Number(cust!.id), U = Number(user.id), CASH = Number(cash!.id);
  const all = new Set(PERMISSIONS.map((p) => p.key));
  const mk = (perms: Set<string>) => ({ user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), rental: true }, settings: { ...(business.settings ?? {}), rental: { graceMinutes: 30 } } }, permissions: perms, denied: new Set<string>(), locationIds: [L, F] } as unknown as Session);
  const session = mk(all);
  const without = (...keys: string[]) => mk(new Set([...all].filter((k) => !keys.includes(k))));
  const taxCat = async (rate: number) => {
    const [cat] = await tx.execute<{ id: number }>(sql`insert into tax_categories (business_id, name, nominal_rate) values (${bid}, ${`P-GST${rate}-` + Math.random()}, ${rate}) returning id`);
    await tx.execute(sql`insert into tax_rules (business_id, tax_category_id, components) values (${bid}, ${cat!.id}, ${JSON.stringify([{ component: "CGST", rate: rate / 2 }, { component: "SGST", rate: rate / 2 }])}::jsonb)`);
    return Number(cat!.id);
  };
  const product = async (name: string, tracking: "unit" | "bulk", rates: Array<{ tier: string; hours: number; price: number; ins?: number }>, o: { taxCategoryId?: number | null } = {}) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, enable_serial_numbers, is_rentable, rental_tracking, rental_deposit, tax_category_id)
      values (${bid}, ${name}, ${name + Math.floor(Math.random() * 1e6)}, ${unit!.id}, ${tracking === "unit"}, true, ${tracking}, 0, ${o.taxCategoryId ?? null}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${p!.id}, ${name + "-v" + Math.floor(Math.random() * 1e6)}) returning id`);
    for (const r of rates) await tx.execute(sql`insert into rental_rates (business_id, product_id, tier, hours, price, insurance_price) values (${bid}, ${p!.id}, ${r.tier}, ${r.hours}, ${r.price}, ${r.ins ?? null})`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  const receive = async (pv: { productId: number; variationId: number }, qty: number, serials?: string[]) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"p" + Math.random()}, ${bid}, ${F}, 'purchase', 'received', now(), ${U}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${pv.productId}, ${pv.variationId}, ${qty}) returning id`);
    await receiveStock(tx, { businessId: bid, locationId: F, variationId: pv.variationId, productId: pv.productId, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: U, type: "purchase", qty, unitCost: 1000, serials: serials?.map((n) => ({ number: n })) });
  };
  const sn = () => "RPT" + Math.floor(Math.random() * 1e12);
  const save = (o: { startAt: Date; endAt: Date; lines: unknown[]; discountType?: string; discountValue?: number; delivery?: unknown }, s: Session = session) =>
    saveRentalTx(tx, s, saveRentalSchema.parse({ contactId: C, locationId: F, startAt: o.startAt, endAt: o.endAt, lines: o.lines, discountType: o.discountType ?? null, discountValue: o.discountValue ?? 0, delivery: o.delivery }));
  const book = async (o: Parameters<typeof save>[0]) => { const r = await save(o); await confirmRentalTx(tx, session, r.id); return r; };
  const bill = async (rentalId: number) => (await tx.execute<{ grand_total: string; tax_amount: string; discount_amount: string; status: string }>(sql`
    select d.grand_total::text, d.tax_amount::text, d.discount_amount::text, d.status from documents d join rental_orders r on r.sale_document_id = d.id where r.id = ${rentalId}`))[0]!;
  const bookingIds = async (rentalId: number) => (await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${rentalId} and status = 'out' order by id`)).map((r) => Number(r.id));
  return { bid, F, C, U, CASH, session, without, taxCat, product, receive, sn, save, book, bill, bookingIds };
}

const hoursFromNow = (h: number) => new Date(Date.now() + h * H);

run("rental parity (DB)", () => {
  it("custom tier: saved on the rates screen and priced by the solver on a rental", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const p = await f.product("P-Speaker", "bulk", []);
      await f.receive(p, 5);
      await expect(saveRatesTx(tx, f.session, ratesSchema.parse({ productId: p.productId, isRentable: true, tracking: "bulk", rates: [{ tier: "custom", price: 100 }] }))).rejects.toThrow(/length in hours/);
      await saveRatesTx(tx, f.session, ratesSchema.parse({ productId: p.productId, isRentable: true, tracking: "bulk", rates: [{ tier: "day", price: 500 }, { tier: "custom", hours: 6, price: 150 }, { tier: "custom", hours: 3, price: 90 }] }));
      const rows = await tx.execute<{ tier: string; hours: number }>(sql`select tier, hours from rental_rates where product_id = ${p.productId} order by hours`);
      expect(rows.map((r) => `${r.tier}:${r.hours}`)).toEqual(["custom:3", "custom:6", "day:24"]);
      const r = await f.save({ startAt: hoursFromNow(24), endAt: hoursFromNow(24 + 33), lines: [{ productId: p.productId, qty: 2 }] });
      const [line] = await tx.execute<{ rent: string; breakdown: Array<{ tier: string; hours: number; units: number }> }>(sql`select rent_amount::text rent, pricing_breakdown breakdown from rental_lines where rental_id = ${r.id}`);
      // 33 h (− 30 min grace = 33 h, rounded up) → 1 day + 6 h + 3 h = 740 per speaker
      expect(Number(line!.rent)).toBe(1480);
      expect(line!.breakdown.map((b) => `${b.units}×${b.tier}:${b.hours}`)).toEqual(["1×day:24", "1×custom:6", "1×custom:3"]);
    });
  });

  it("rental tax: rent tax category (else the product's tax), tax included in the rate or added — on the bill and the quote", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const gst18 = await f.taxCat(18), gst12 = await f.taxCat(12);
      const cam = await f.product("P-Camera", "bulk", [{ tier: "day", hours: 24, price: 1000 }], { taxCategoryId: gst12 });
      await f.receive(cam, 4);
      const range = { startAt: hoursFromNow(24), endAt: hoursFromNow(48) };
      // no rental tax set: the product's own 12%, inside the rate
      const a = await f.book({ ...range, lines: [{ productId: cam.productId, qty: 1 }] });
      expect(Number((await f.bill(a.id)).grand_total)).toBe(1000);
      expect(Number((await f.bill(a.id)).tax_amount)).toBeCloseTo(107.14, 2);
      // rental tax 18%, inclusive
      await saveRatesTx(tx, f.session, ratesSchema.parse({ productId: cam.productId, isRentable: true, tracking: "bulk", rates: [{ tier: "day", price: 1000 }], rentTaxCategoryId: gst18, rentTaxInclusive: true }));
      const b = await f.book({ ...range, lines: [{ productId: cam.productId, qty: 1 }] });
      expect(Number((await f.bill(b.id)).grand_total)).toBe(1000);
      expect(Number((await f.bill(b.id)).tax_amount)).toBeCloseTo(152.54, 2);
      // rental tax 18%, added on top of the rate
      await saveRatesTx(tx, f.session, ratesSchema.parse({ productId: cam.productId, isRentable: true, tracking: "bulk", rates: [{ tier: "day", price: 1000 }], rentTaxCategoryId: gst18, rentTaxInclusive: false }));
      const quote = await quoteTx(tx, f.session, quoteSchema.parse({ contactId: f.C, locationId: f.F, ...range, lines: [{ productId: cam.productId, qty: 1 }], discountType: "percentage", discountValue: 10 }));
      expect(quote.totals.tax).toBe("162.00");      // 18% of (1000 − 10%)
      expect(quote.totals.total).toBe("1062.00");   // (1000 + 180) − 10% of the taxed rent
      const c = await f.book({ ...range, lines: [{ productId: cam.productId, qty: 1 }], discountType: "percentage", discountValue: 10 });
      const bc = await f.bill(c.id);
      expect(Number(bc.grand_total)).toBe(1062);
      expect(Number(bc.tax_amount)).toBe(162);
      // the delivery charge carries the tax chosen for it
      const d = await f.book({ ...range, lines: [{ productId: cam.productId, qty: 1 }], delivery: { required: true, address: "Shop road", charge: 100, at: hoursFromNow(23), pickupAt: hoursFromNow(49), taxCategoryId: gst18, taxInclusive: false } });
      expect(Number((await f.bill(d.id)).grand_total)).toBe(1180 + 118);
      const [dl] = await tx.execute<{ delivery: { at: string; pickupAt: string; taxCategoryId: number } }>(sql`select delivery from rental_orders where id = ${d.id}`);
      expect(dl!.delivery.taxCategoryId).toBe(gst18);
      expect(new Date(dl!.delivery.pickupAt).getTime()).toBeGreaterThan(new Date(dl!.delivery.at).getTime());
    });
  });

  it("discount and insurance change after hand over (audited); a discount at take back and at settle", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const cam = await f.product("P-Cam2", "bulk", [{ tier: "day", hours: 24, price: 500, ins: 50 }]);
      await f.receive(cam, 3);
      const r = await f.book({ startAt: hoursFromNow(-1), endAt: hoursFromNow(47), lines: [{ productId: cam.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
      expect(Number((await f.bill(r.id)).grand_total)).toBe(1000);
      await expect(adjustRentalTx(tx, f.without("rental.discount", "rental.edit_price"), adjustSchema.parse({ id: r.id, discount: { type: "fixed", value: 100 }, reason: "regular" }))).rejects.toThrow(/rental.discount/);
      await adjustRentalTx(tx, f.session, adjustSchema.parse({ id: r.id, discount: { type: "fixed", value: 100 }, reason: "regular" }));
      expect(Number((await f.bill(r.id)).grand_total)).toBe(900);
      const [line] = await tx.execute<{ id: number }>(sql`select id::int from rental_lines where rental_id = ${r.id}`);
      await adjustRentalTx(tx, f.without("rental.discount", "rental.edit_price"), adjustSchema.parse({ id: r.id, insurance: [{ lineId: line!.id, insurance: true }], reason: "asked for cover" }));
      expect(Number((await f.bill(r.id)).grand_total)).toBe(1000); // + 2 days of insurance (100)
      const audit = await tx.execute<{ action: string }>(sql`select action from audit_logs where entity = 'rental' and entity_id = ${r.id} order by id`);
      expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["discount_changed", "insurance_changed"]));
      // a discount at take back
      const [b] = await f.bookingIds(r.id);
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: [{ bookingId: b }], discount: { type: "percentage", value: 20, reason: "late delivery" } }));
      expect(Number((await f.bill(r.id)).grand_total)).toBe(880); // (1000 + 100 insurance) − 20%
      // and one more change at settle; the bill is then final and closed
      await settleTx(tx, f.session, settleSchema.parse({ id: r.id, discount: { type: "fixed", value: 150 } }));
      const fin = await f.bill(r.id);
      expect(fin.status).toBe("final");
      expect(Number(fin.grand_total)).toBe(950);
      await expect(adjustRentalTx(tx, f.session, adjustSchema.parse({ id: r.id, discount: { type: "fixed", value: 10 }, reason: "x" }))).rejects.toThrow(/closed|final/);
    });
  });

  it("availability board: total, booked, on hold and free per item for a range", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const cam = await f.product("P-Cam3", "unit", [{ tier: "day", hours: 24, price: 500 }]);
      const serials = [f.sn(), f.sn(), f.sn(), f.sn()].sort();
      await f.receive(cam, 4, serials);
      const ids = (await tx.execute<{ id: number }>(sql`select id::int from product_serials where serial_number in ${serials} order by serial_number`)).map((r) => Number(r.id));
      const chairs = await f.product("P-Chair", "bulk", [{ tier: "day", hours: 24, price: 20 }]);
      await f.receive(chairs, 10);
      const range = { startAt: hoursFromNow(24), endAt: hoursFromNow(72) };
      await f.book({ ...range, lines: [{ productId: cam.productId, qty: 1, serialId: ids[0] }, { productId: chairs.productId, qty: 6 }] });
      await f.book({ startAt: hoursFromNow(60), endAt: hoursFromNow(100), lines: [{ productId: cam.productId, qty: 1, serialId: ids[1] }] });
      await f.book({ startAt: hoursFromNow(200), endAt: hoursFromNow(220), lines: [{ productId: cam.productId, qty: 1, serialId: ids[2] }] }); // outside the range
      await tx.execute(sql`insert into serial_holds (business_id, serial_id, kind, start_at, end_at, reason) values (${f.bid}, ${ids[3]}, 'maintenance', ${hoursFromNow(30).toISOString()}, ${hoursFromNow(40).toISOString()}, 'lens clean')`);
      const board = await availabilityTx(tx, f.session, { locationId: f.F, start: range.startAt, end: range.endAt });
      const c = board.find((r) => r.productId === cam.productId)!;
      expect({ total: c.total, booked: c.booked, onHold: c.onHold, free: c.free }).toEqual({ total: 4, booked: 2, onHold: 1, free: 1 });
      expect(c.units.find((u) => u.id === ids[3])?.holdReason).toBe("lens clean");
      expect(c.units.find((u) => u.id === ids[0])?.rentals).toHaveLength(1);
      const ch = board.find((r) => r.productId === chairs.productId)!;
      expect({ total: ch.total, booked: ch.booked, free: ch.free }).toEqual({ total: 10, booked: 6, free: 4 });
      // a later range: everything free but the far booking's unit
      const later = (await availabilityTx(tx, f.session, { locationId: f.F, start: hoursFromNow(205), end: hoursFromNow(210) })).find((r) => r.productId === cam.productId)!;
      expect({ booked: later.booked, free: later.free }).toEqual({ booked: 1, free: 3 });
    });
  });

  it("extension: same tier repeated or the cheapest re-quote; late return charged the way staff pick", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const cam = await f.product("P-Cam4", "bulk", [{ tier: "day", hours: 24, price: 500 }, { tier: "week", hours: 168, price: 2500 }]);
      await f.receive(cam, 4);
      const start = hoursFromNow(-1);
      const mk = () => f.book({ startAt: start, endAt: new Date(start.getTime() + 144 * H), lines: [{ productId: cam.productId, qty: 1 }] });
      const a = await mk();
      expect(Number((await f.bill(a.id)).grand_total)).toBe(2500); // 6 days → 1 week
      const to = new Date(start.getTime() + 192 * H);
      // previews run in a savepoint that is rolled back (the action does the same)
      const preview = async (mode: "same_tier" | "requote") => {
        let out: Awaited<ReturnType<typeof extendTx>> | null = null;
        await tx.transaction(async (t) => { out = await extendTx(t as unknown as Tx, f.session, extendSchema.parse({ id: a.id, endAt: to, mode }), { preview: true }); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
        return out!;
      };
      const pv = await preview("same_tier");
      expect(pv.delta).toBe("1000.00");
      const pr = await preview("requote");
      expect(pr.delta).toBe("500.00");
      // apply the same-tier choice: the breakdown is kept (a later re-price does not undo it)
      await extendTx(tx, f.session, extendSchema.parse({ id: a.id, endAt: to, mode: "same_tier" }));
      const [l] = await tx.execute<{ rent: string; mode: string }>(sql`select rent_amount::text rent, pricing_mode mode from rental_lines where rental_id = ${a.id}`);
      expect([Number(l!.rent), l!.mode]).toEqual([3500, "same_tier"]);
      expect(Number((await f.bill(a.id)).grand_total)).toBe(3500);

      // late return: 2 days late on a 6-day (1 week) rental — same tier 1,000 vs re-quote 500
      const late = await f.book({ startAt: hoursFromNow(-192.25), endAt: hoursFromNow(-48.25), lines: [{ productId: cam.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: late.id }));
      const [bk] = await f.bookingIds(late.id);
      const res = await takeBackTx(tx, f.session, takeBackSchema.parse({ id: late.id, items: [{ bookingId: bk, lateMode: "requote" }] }));
      expect(res.items[0]!.options?.sameTier.amount).toBe("1000.00");
      expect(res.items[0]!.options?.requote.amount).toBe("500.00");
      expect(res.items[0]!.lateFee).toBe("500.00");
      expect(Number((await f.bill(late.id)).grand_total)).toBe(3000);
    });
  });

  it("forced tier / typed breakdown on a line need rental.edit_price and are logged", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const cam = await f.product("P-Cam5", "bulk", [{ tier: "day", hours: 24, price: 500 }, { tier: "week", hours: 168, price: 2500 }]);
      await f.receive(cam, 2);
      const range = { startAt: hoursFromNow(24), endAt: hoursFromNow(24 + 72) };
      await expect(f.save({ ...range, lines: [{ productId: cam.productId, qty: 1, forceTier: { tier: "week" } }] }, f.without("rental.edit_price"))).rejects.toThrow(/edit_price/);
      const a = await f.book({ ...range, lines: [{ productId: cam.productId, qty: 1, forceTier: { tier: "week" } }] });
      expect(Number((await f.bill(a.id)).grand_total)).toBe(2500);
      const b = await f.book({ ...range, lines: [{ productId: cam.productId, qty: 1, manualBreakdown: [{ tier: "day", hours: 24, units: 3, unitPrice: 400 }] }] });
      expect(Number((await f.bill(b.id)).grand_total)).toBe(1200);
      const logged = await tx.execute<{ n: number }>(sql`select count(*)::int n from audit_logs where entity = 'rental' and entity_id in (${a.id}, ${b.id}) and action = 'price_override'`);
      expect(logged[0]!.n).toBe(2);
    });
  });

  it("utilisation per unit sits next to the per-product figure", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const cam = await f.product("P-Cam6", "unit", [{ tier: "day", hours: 24, price: 500 }]);
      const serials = [f.sn(), f.sn()].sort();
      await f.receive(cam, 2, serials);
      const ids = (await tx.execute<{ id: number }>(sql`select id::int from product_serials where serial_number in ${serials} order by serial_number`)).map((r) => Number(r.id));
      const r = await f.book({ startAt: hoursFromNow(-30), endAt: hoursFromNow(-6), lines: [{ productId: cam.productId, qty: 1, serialId: ids[0] }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
      const from = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() - 3 * 86400000));
      const rep = await rentalReportTx(tx, f.session, { from, to: today });
      const u0 = rep.unitUtilisation.find((u) => u.serialId === ids[0])!;
      const u1 = rep.unitUtilisation.find((u) => u.serialId === ids[1])!;
      expect(u0.bookedHours).toBeGreaterThanOrEqual(29); // out since 30 h ago (overdue runs to now)
      expect(u1.bookedHours).toBe(0);
      expect(u0.pct).toBeGreaterThan(0);
      expect(rep.utilisation.find((p) => p.productId === cam.productId)!.bookedHours).toBe(u0.bookedHours);
    });
  });
});

run("rental unit photos", () => {
  it("photos are kept per unit (booking) and loaded for all of a rental's units in one go", { timeout: 60000 }, async () => {
    const { listAttachmentsMany } = await import("../src/lib/services/attachments");
    await inRollback(async (tx) => {
      const [b] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
      const bid = Number(b!.id);
      const row = (entityId: number, kind: string) => ({ businessId: bid, entity: "rental_booking", entityId, kind, storageKey: `${bid}/rental_booking/${entityId}/x-${kind}.jpg`, fileName: `${kind}.jpg`, contentType: "image/jpeg", size: 10 });
      await tx.insert(schema.attachments).values([row(900001, "before"), row(900001, "after"), row(900002, "before"),
        { ...row(900003, "photo"), entity: "rental" }]); // a rental-level photo with a clashing id is not a unit's
      const m = await listAttachmentsMany(tx, bid, "rental_booking", [900001, 900002, 900003]);
      expect(m.get(900001)?.map((a) => a.kind)).toEqual(["before", "after"]);
      expect(m.get(900002)?.length).toBe(1);
      expect(m.has(900003)).toBe(false);
      expect((await listAttachmentsMany(tx, bid, "rental_booking", [])).size).toBe(0);
    });
  });
});
