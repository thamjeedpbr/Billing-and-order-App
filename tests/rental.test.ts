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
import { customerBalanceSql, walletBalance } from "../src/lib/services/customer-balance";
import {
  cancelRentalTx, cancelSchema, collectSchema, collectTx, confirmRentalTx, extendSchema, extendTx, handOverSchema, handOverTx, saveRentalSchema, saveRentalTx, settleSchema, settleTx, takeBackSchema, takeBackTx, moneyOf,
} from "../src/lib/services/rental";
import { owedTx, refundRentalTx, refundSchema } from "../src/lib/services/rental-desk";
import { glSql } from "../src/lib/services/gl";
import { contactLedger } from "../src/lib/services/ledger";

/**
 * Rental (modules/rental.md, docs/25 M3): bookings under locks, late fees, deposits, cancel rules, price authority,
 * tenant isolation. Each test in a rolled-back transaction against TEST_DATABASE_URL (tests/setup-db.ts).
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const H = 3600000;
const hoursFromNow = (h: number) => new Date(Date.now() + h * H);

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
  const [fleet] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name, is_rental_fleet) values (${bid}, ${"RF" + Math.floor(Math.random() * 1e6)}, 'Rental fleet', true) returning id`);
  const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'T-Renter', '9000077777') returning id`);
  const L = Number(loc!.id), F = Number(fleet!.id), C = Number(cust!.id), U = Number(user.id), CASH = Number(cash!.id);
  const all = new Set(PERMISSIONS.map((p) => p.key));
  const mk = (perms: Set<string>) => ({ user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), rental: true }, settings: { ...(business.settings ?? {}), rental: { graceMinutes: 30 } } }, permissions: perms, denied: new Set<string>(), locationIds: [L, F] } as unknown as Session);
  const session = mk(all);
  const without = (...keys: string[]) => mk(new Set([...all].filter((k) => !keys.includes(k))));

  const product = async (name: string, tracking: "unit" | "bulk", dayPrice: number, deposit: number) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, enable_serial_numbers, is_rentable, rental_tracking, rental_deposit)
      values (${bid}, ${name}, ${name + Math.floor(Math.random() * 1e6)}, ${unit!.id}, ${tracking === "unit"}, true, ${tracking}, ${deposit}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${p!.id}, ${name + "-v" + Math.floor(Math.random() * 1e6)}) returning id`);
    await tx.execute(sql`insert into rental_rates (business_id, product_id, tier, hours, price) values (${bid}, ${p!.id}, 'day', 24, ${dayPrice})`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  const receive = async (pv: { productId: number; variationId: number }, qty: number, serials?: string[]) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${F}, 'purchase', 'received', now(), ${U}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${pv.productId}, ${pv.variationId}, ${qty}) returning id`);
    await receiveStock(tx, { businessId: bid, locationId: F, variationId: pv.variationId, productId: pv.productId, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: U, type: "purchase", qty, unitCost: 1000, serials: serials?.map((n) => ({ number: n })) });
  };
  const sn = () => "RNT" + Math.floor(Math.random() * 1e12);
  const cam = await product("T-Camera", "unit", 500, 2000);
  const camSerials = [sn(), sn()];
  await receive(cam, 2, camSerials);
  const serialIds = (await tx.execute<{ id: number }>(sql`select id from product_serials where business_id = ${bid} and serial_number in ${camSerials} order by serial_number`)).map((r) => Number(r.id));
  const chairs = await product("T-Chair", "bulk", 20, 0);
  await receive(chairs, 10);

  const save = (o: { startAt: Date; endAt: Date; lines: unknown[]; contactId?: number }, s: Session = session) =>
    saveRentalTx(tx, s, saveRentalSchema.parse({ contactId: o.contactId ?? C, locationId: F, startAt: o.startAt, endAt: o.endAt, lines: o.lines }));
  const book = async (o: { startAt: Date; endAt: Date; lines: unknown[] }) => { const r = await save(o); await confirmRentalTx(tx, session, r.id); return r; };
  const serialStatus = async (id: number) => (await tx.execute<{ status: string }>(sql`select status from product_serials where id = ${id}`))[0]!.status;
  const billLines = async (rentalId: number) => (await tx.execute<{ description: string; line_total: string }>(sql`
    select dl.description, dl.line_total from document_lines dl join rental_orders r on r.sale_document_id = dl.document_id where r.id = ${rentalId} order by dl.line_no`)).map((r) => ({ description: r.description, total: Number(r.line_total) }));
  return { bid, L, F, C, U, CASH, session, without, cam, chairs, serialIds, save, book, serialStatus, billLines, business };
}

run("rental", () => {
  it("two overlapping confirms on one unit: the second is refused; a later booking of a rented unit is fine", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const S1 = f.serialIds[0]!;
      const a = await f.book({ startAt: hoursFromNow(24), endAt: hoursFromNow(72), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      expect((await tx.execute<{ n: number }>(sql`select count(*)::int n from rental_bookings where rental_id = ${a.id} and status = 'held'`))[0]!.n).toBe(1);
      const b = await f.save({ startAt: hoursFromNow(48), endAt: hoursFromNow(96), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      await expect(confirmRentalTx(tx, f.session, b.id)).rejects.toThrow(/booked on/);
      // no unit picked: Confirm takes the other free one
      const c = await f.book({ startAt: hoursFromNow(48), endAt: hoursFromNow(96), lines: [{ productId: f.cam.productId, qty: 1 }] });
      const [line] = await tx.execute<{ serial_id: number }>(sql`select serial_id::int from rental_lines where rental_id = ${c.id}`);
      expect(Number(line!.serial_id)).toBe(f.serialIds[1]);
      // and with both taken, a third is refused
      const d = await f.save({ startAt: hoursFromNow(50), endAt: hoursFromNow(60), lines: [{ productId: f.cam.productId, qty: 1 }] });
      await expect(confirmRentalTx(tx, f.session, d.id)).rejects.toThrow(/no free unit/);
    });
  });

  it("bulk: 10 chairs at the fleet, 7 booked → 4 refused, 3 accepted", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const range = { startAt: hoursFromNow(24), endAt: hoursFromNow(48) };
      await f.book({ ...range, lines: [{ productId: f.chairs.productId, qty: 7 }] });
      const four = await f.save({ ...range, lines: [{ productId: f.chairs.productId, qty: 4 }] });
      await expect(confirmRentalTx(tx, f.session, four.id)).rejects.toThrow(/only 3 free/);
      await f.book({ ...range, lines: [{ productId: f.chairs.productId, qty: 3 }] });
      // other dates are free again
      await f.book({ startAt: hoursFromNow(100), endAt: hoursFromNow(120), lines: [{ productId: f.chairs.productId, qty: 10 }] });
    });
  });

  it("an overdue out booking blocks a booking that starts after its end (until it comes back)", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const S1 = f.serialIds[0]!;
      const a = await f.book({ startAt: hoursFromNow(-72), endAt: hoursFromNow(-24), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }, { productId: f.chairs.productId, qty: 10 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: a.id }));
      expect(await f.serialStatus(S1)).toBe("rented");
      const b = await f.save({ startAt: hoursFromNow(-12), endAt: hoursFromNow(24), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      await expect(confirmRentalTx(tx, f.session, b.id)).rejects.toThrow(/overdue/);
      const c = await f.save({ startAt: hoursFromNow(-12), endAt: hoursFromNow(24), lines: [{ productId: f.chairs.productId, qty: 1 }] });
      await expect(confirmRentalTx(tx, f.session, c.id)).rejects.toThrow(/only 0 free/);
      // a booking from next week is allowed (the overdue one runs to now), but the unit can't be handed over while out
      const later = await f.book({ startAt: hoursFromNow(170), endAt: hoursFromNow(200), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      await expect(handOverTx(tx, f.session, handOverSchema.parse({ id: later.id }))).rejects.toThrow(/is rented/);
    });
  });

  it("late take-back adds a late fee line; waiving needs permission; extend re-prices", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await f.book({ startAt: hoursFromNow(-48), endAt: hoursFromNow(-24), lines: [{ productId: f.cam.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: a.id }));
      const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${a.id}`);
      await expect(takeBackTx(tx, f.without("rental.waive_late_fee"), takeBackSchema.parse({ id: a.id, items: [{ bookingId: b!.id, condition: "good", waiveLateFee: true, waiveReason: "friend" }] }))).rejects.toThrow(/waive_late_fee/);
      const r = await takeBackTx(tx, f.session, takeBackSchema.parse({ id: a.id, items: [{ bookingId: b!.id, condition: "good" }] }));
      expect(r.allBack).toBe(true);
      const lines = await f.billLines(a.id);
      expect(lines.find((l) => l.description.startsWith("Late fee"))?.total).toBe(500);
      expect(lines.reduce((x, l) => x + l.total, 0)).toBe(1000);

      const e = await f.book({ startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: f.chairs.productId, qty: 2 }] });
      const ext = await extendTx(tx, f.session, extendSchema.parse({ id: e.id, endAt: hoursFromNow(72) }));
      expect(ext.delta).toBe("40.00");
      expect((await f.billLines(e.id)).reduce((x, l) => x + l.total, 0)).toBe(80);
    });
  });

  it("deposit 2,000 + damage 500 → 500 applied, 1,500 refunded, nothing held, wallet untouched by the deposit", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const S1 = f.serialIds[0]!;
      const start = hoursFromNow(-24), end = new Date(Date.now() + 10 * 60000);
      const a = await f.book({ startAt: start, endAt: end, lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      const wallet0 = Number(await walletBalance(tx, f.C));
      await handOverTx(tx, f.session, handOverSchema.parse({ id: a.id, deposit: { paymentMethodId: f.CASH, amount: 2000 }, advance: { paymentMethodId: f.CASH, amount: 500 } }));
      expect(Number(await walletBalance(tx, f.C))).toBe(wallet0 + 500);
      expect((await moneyOf(tx, f.bid, { id: a.id, saleDocumentId: null })).held).toBe("2000.00");
      const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${a.id}`);
      await expect(takeBackTx(tx, f.without("rental.charge_damage"), takeBackSchema.parse({ id: a.id, items: [{ bookingId: b!.id, condition: "damaged", damageCharge: 500 }] }))).rejects.toThrow(/charge_damage/);
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: a.id, items: [{ bookingId: b!.id, returnedAt: end, condition: "damaged", damageCharge: 500 }] }));
      expect(await f.serialStatus(S1)).toBe("damaged");
      const r = await settleTx(tx, f.session, settleSchema.parse({ id: a.id, useDeposit: true, refund: { paymentMethodId: f.CASH } }));
      expect(r).toMatchObject({ depositUsed: "500.00", refunded: "1500.00", held: "0.00", closed: true, due: "0.00" });
      expect(r.docNo).toBeTruthy();
      const [doc] = await tx.execute<{ status: string; grand_total: string; paid_total: string }>(sql`select status, grand_total, paid_total from documents where id = ${r.billId}`);
      expect(doc).toMatchObject({ status: "final" });
      expect(Number(doc!.grand_total)).toBe(1000);
      expect(Number(doc!.paid_total)).toBe(1000);
      expect(Number(await walletBalance(tx, f.C))).toBe(wallet0);
      const [ro] = await tx.execute<{ status: string }>(sql`select status from rental_orders where id = ${a.id}`);
      expect(ro!.status).toBe("closed");
      // a damaged unit is not bookable
      const again = await f.save({ startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      await expect(confirmRentalTx(tx, f.session, again.id)).rejects.toThrow(/damaged/);
    });
  });

  it("a lost unit is written off by a stock adjustment and the replacement is billed", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const S1 = f.serialIds[0]!;
      const a = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(20), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: a.id }));
      const level = async () => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${f.cam.variationId} and location_id = ${f.F}`))[0]?.q ?? 0);
      expect(await level()).toBe(2);
      const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${a.id}`);
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: a.id, items: [{ bookingId: b!.id, condition: "lost", damageCharge: 15000 }] }));
      expect(await f.serialStatus(S1)).toBe("lost");
      expect(await level()).toBe(1);
      const [adj] = await tx.execute<{ n: number }>(sql`select count(*)::int n from documents where business_id = ${f.bid} and type = 'stock_adjustment' and meta ->> 'rentalId' = ${String(a.id)}`);
      expect(adj!.n).toBe(1);
      expect((await f.billLines(a.id)).find((l) => l.description.startsWith("Damage"))?.total).toBe(15000);
    });
  });

  it("cancel while out is refused; cancel a confirmed rental frees the unit", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const S1 = f.serialIds[0]!;
      const a = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(20), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: a.id }));
      await expect(cancelRentalTx(tx, f.session, cancelSchema.parse({ id: a.id, reason: "changed mind" }))).rejects.toThrow(/take them back first/);
      const c = await f.book({ startAt: hoursFromNow(100), endAt: hoursFromNow(120), lines: [{ productId: f.cam.productId, qty: 1, serialId: f.serialIds[1] }] });
      await cancelRentalTx(tx, f.session, cancelSchema.parse({ id: c.id, reason: "not needed" }));
      const [doc] = await tx.execute<{ status: string }>(sql`select d.status from documents d join rental_orders r on r.sale_document_id = d.id where r.id = ${c.id}`);
      expect(doc!.status).toBe("cancelled");
      await f.book({ startAt: hoursFromNow(100), endAt: hoursFromNow(120), lines: [{ productId: f.cam.productId, qty: 1, serialId: f.serialIds[1] }] });
    });
  });

  it("the price can't be changed without rental.edit_price; with it, a reason is needed and the change is logged", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const range = { startAt: hoursFromNow(24), endAt: hoursFromNow(48) };
      await expect(f.save({ ...range, lines: [{ productId: f.chairs.productId, qty: 2, priceOverride: 1, overrideReason: "regular" }] }, f.without("rental.edit_price"))).rejects.toThrow(/edit_price/);
      await expect(f.save({ ...range, lines: [{ productId: f.chairs.productId, qty: 2, priceOverride: 1 }] })).rejects.toThrow(/say why/);
      const ok = await f.save({ ...range, lines: [{ productId: f.chairs.productId, qty: 2, priceOverride: 30, overrideReason: "regular" }] });
      const [l] = await tx.execute<{ rent_amount: string }>(sql`select rent_amount from rental_lines where rental_id = ${ok.id}`);
      expect(Number(l!.rent_amount)).toBe(30);
      // without the key the server's price is used whatever the screen showed
      const plain = await f.save({ ...range, lines: [{ productId: f.chairs.productId, qty: 2 }] }, f.without("rental.edit_price"));
      const [p] = await tx.execute<{ rent_amount: string }>(sql`select rent_amount from rental_lines where rental_id = ${plain.id}`);
      expect(Number(p!.rent_amount)).toBe(40);
    });
  });

  it("tenant isolation: another business's product, customer and unit are unknown", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [b2] = await tx.execute<{ id: number }>(sql`insert into businesses (name) values ('T-Other rental biz') returning id`);
      const [u2] = await tx.execute<{ id: number }>(sql`insert into units (business_id, name, short_name) values (${b2!.id}, 'Piece', 'pc') returning id`);
      const [p2] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, is_rentable, rental_tracking) values (${b2!.id}, 'T-Foreign', 'T-FOREIGN', ${u2!.id}, true, 'bulk') returning id`);
      const [c2] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${b2!.id}, 'customer', 'T-Foreign', '9000088888') returning id`);
      const range = { startAt: hoursFromNow(24), endAt: hoursFromNow(48) };
      await expect(f.save({ ...range, lines: [{ productId: Number(p2!.id), qty: 1 }] })).rejects.toThrow(/Unknown product/);
      await expect(f.save({ ...range, contactId: Number(c2!.id), lines: [{ productId: f.chairs.productId, qty: 1 }] })).rejects.toThrow(/Pick a customer/);
      const [v2] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${b2!.id}, ${p2!.id}, 'T-FOREIGN-V') returning id`);
      const [s2] = await tx.execute<{ id: number }>(sql`insert into product_serials (business_id, product_id, variation_id, serial_number) values (${b2!.id}, ${p2!.id}, ${v2!.id}, 'T-FOREIGN-SN') returning id`);
      await expect(f.save({ ...range, lines: [{ productId: f.cam.productId, qty: 1, serialId: Number(s2!.id) }] })).rejects.toThrow(/unknown unit/);
      const mine = await f.save({ ...range, lines: [{ productId: f.chairs.productId, qty: 1 }] });
      const other = { ...f.session, business: { ...f.session.business!, id: Number(b2!.id) } } as Session;
      await expect(confirmRentalTx(tx, other, mine.id)).rejects.toThrow(/not found/);
    });
  });
});

// ───────────────────────────── extras (docs/25 M3/M4) ─────────────────────────────
import {
  addItemSchema, addItemTx, addonSchema, addRentalAddonTx, rentalAddonSchema, saveAddonTx, swapSchema, swapUnitTx, holdSchema, createHoldTx, releaseHoldTx,
  interimSchema, interimBillTx, publicRentalTx, acceptQuoteTx, rentalDailyTx, monthlyBillDue, MONTH_MS,
} from "../src/lib/services/rental-extras";
import { quoteSchema, quoteTx } from "../src/lib/services/rental";
import { rentalReportTx } from "../src/lib/services/rental-reports";

const withSettings = (s: Session, rental: Record<string, unknown>) => ({ ...s, business: { ...s.business!, settings: { ...(s.business!.settings ?? {}), rental: { graceMinutes: 30, ...rental } } } }) as Session;
const doc = async (tx: Tx, rentalId: number) => (await tx.execute<{ id: number; status: string; grand_total: string; discount_amount: string; subtotal: string }>(sql`
  select d.id::int, d.status, d.grand_total, d.discount_amount, d.subtotal from documents d join rental_orders r on r.sale_document_id = d.id where r.id = ${rentalId}`))[0]!;

run("rental extras", () => {
  it("the order discount sits on the bill header; line prices stay the real rates", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await saveRentalTx(tx, f.session, saveRentalSchema.parse({ contactId: f.C, locationId: f.F, startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: f.chairs.productId, qty: 2 }], discountType: "fixed", discountValue: 10 }));
      await confirmRentalTx(tx, f.session, r.id);
      const lines = await f.billLines(r.id);
      expect(lines[0]!.total).toBe(40);
      const d = await doc(tx, r.id);
      expect(Number(d.discount_amount)).toBe(10);
      expect(Number(d.grand_total)).toBe(30);
      const p = await saveRentalTx(tx, f.session, saveRentalSchema.parse({ contactId: f.C, locationId: f.F, startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: f.chairs.productId, qty: 5 }], discountType: "percentage", discountValue: 10 }));
      await confirmRentalTx(tx, f.session, p.id);
      expect(Number((await doc(tx, p.id)).grand_total)).toBe(90);
    });
  });

  it("per-line extend moves only that item; the order end is the latest line end", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.book({ startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: f.cam.productId, qty: 1 }, { productId: f.chairs.productId, qty: 2 }] });
      const ls = await tx.execute<{ id: number; product_id: number }>(sql`select id::int, product_id::int from rental_lines where rental_id = ${r.id} order by id`);
      const chairLine = ls.find((l) => Number(l.product_id) === f.chairs.productId)!.id;
      const ext = await extendTx(tx, f.session, extendSchema.parse({ id: r.id, endAt: hoursFromNow(72), lineIds: [chairLine] }));
      expect(ext.delta).toBe("40.00");
      const ends = await tx.execute<{ product_id: number; end_at: Date }>(sql`select product_id::int, end_at from rental_lines where rental_id = ${r.id}`);
      const cam = ends.find((e) => Number(e.product_id) === f.cam.productId)!;
      expect(new Date(cam.end_at).getTime()).toBeLessThan(hoursFromNow(50).getTime());
      const [o] = await tx.execute<{ end_at: Date }>(sql`select end_at from rental_orders where id = ${r.id}`);
      expect(new Date(o!.end_at).getTime()).toBeGreaterThan(hoursFromNow(70).getTime());
    });
  });

  it("swap: old unit damaged, new booking from now to the end on the other unit, price unchanged", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [S1, S2] = f.serialIds as [number, number];
      const r = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(20), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
      const before = Number((await doc(tx, r.id)).grand_total);
      const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${r.id}`);
      await expect(swapUnitTx(tx, f.session, swapSchema.parse({ id: r.id, bookingId: b!.id, serialId: S1, reason: "x" }))).rejects.toThrow(/already on this rental/);
      const res = await swapUnitTx(tx, f.session, swapSchema.parse({ id: r.id, bookingId: b!.id, oldStatus: "damaged", reason: "screen cracked" }));
      expect(res.serialId).toBe(S2);
      expect(await f.serialStatus(S1)).toBe("damaged");
      expect(await f.serialStatus(S2)).toBe("rented");
      const bs = await tx.execute<{ status: string; serial_id: number }>(sql`select status, serial_id::int from rental_bookings where rental_id = ${r.id} order by id`);
      expect(bs.map((x) => x.status)).toEqual(["swapped", "out"]);
      expect(Number((await doc(tx, r.id)).grand_total)).toBe(before);
      // the new unit comes back normally
      const [nb] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${r.id} and status = 'out'`);
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: [{ bookingId: nb!.id }] }));
      expect(await f.serialStatus(S2)).toBe("in_stock");
    });
  });

  it("add-ons: tier price from the longest tier, on the bill; missing on return is charged", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      await tx.execute(sql`insert into rental_rates (business_id, product_id, tier, hours, price) values (${f.bid}, ${f.cam.productId}, 'week', 168, 2500)`);
      const lens = await saveAddonTx(tx, f.session, addonSchema.parse({ productId: f.cam.productId, name: "T-Lens", pricing: "tier", tierPrices: { day: 50, week: 200 } }));
      const bag = await saveAddonTx(tx, f.session, addonSchema.parse({ name: "T-Bag", pricing: "flat", flatPrice: 30 }));
      const r = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(70), lines: [{ productId: f.cam.productId, qty: 1 }] });
      await addRentalAddonTx(tx, f.session, rentalAddonSchema.parse({ id: r.id, addonId: lens.id }));
      await addRentalAddonTx(tx, f.session, rentalAddonSchema.parse({ id: r.id, addonId: bag.id, qty: 2 }));
      let lines = await f.billLines(r.id);
      expect(lines.find((l) => l.description.startsWith("Add-on — T-Lens"))?.total).toBe(50);
      expect(lines.find((l) => l.description.startsWith("Add-on — T-Bag"))?.total).toBe(60);
      await expect(addRentalAddonTx(tx, f.without("rental.edit_price"), rentalAddonSchema.parse({ id: r.id, name: "Cable", price: 10 }))).rejects.toThrow(/edit_price/);
      // extend past a week: the lens follows the longest tier (week)
      await extendTx(tx, f.session, extendSchema.parse({ id: r.id, endAt: hoursFromNow(200) }));
      lines = await f.billLines(r.id);
      expect(lines.find((l) => l.description.startsWith("Add-on — T-Lens"))?.total).toBe(200);
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
      const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${r.id}`);
      const ad = await tx.execute<{ id: number; name: string }>(sql`select id::int, name from rental_order_addons where rental_id = ${r.id} order by id`);
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: [{ bookingId: b!.id }], addons: [{ id: ad[0]!.id, qtyReturned: 1 }, { id: ad[1]!.id, qtyReturned: 1, charge: 25 }] }));
      const [cond] = await tx.execute<{ return_condition: string }>(sql`select return_condition from rental_order_addons where id = ${ad[1]!.id}`);
      expect(cond!.return_condition).toBe("missing");
      expect((await f.billLines(r.id)).find((l) => l.description.startsWith("Missing add-on"))?.total).toBe(25);
    });
  });

  it("an extra item on a running rental goes out now and is billed", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(22), lines: [{ productId: f.cam.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
      await addItemTx(tx, f.session, addItemSchema.parse({ id: r.id, productId: f.chairs.productId, qty: 3 }));
      const [b] = await tx.execute<{ status: string; qty: string }>(sql`select status, qty from rental_bookings where rental_id = ${r.id} and serial_id is null`);
      expect(b!.status).toBe("out");
      expect((await f.billLines(r.id)).find((l) => l.description.startsWith("T-Chair"))?.total).toBe(60);
      await expect(addItemTx(tx, f.session, addItemSchema.parse({ id: r.id, productId: f.chairs.productId, qty: 8 }))).rejects.toThrow(/only 7 free/);
    });
  });

  it("a maintenance hold blocks booking that unit; current holds mark it under maintenance until released", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [S1, S2] = f.serialIds as [number, number];
      const h = await createHoldTx(tx, f.session, holdSchema.parse({ serialId: S1, startAt: hoursFromNow(24), endAt: hoursFromNow(72), reason: "lens clean" }));
      expect(await f.serialStatus(S1)).toBe("in_stock");
      const a = await f.save({ startAt: hoursFromNow(48), endAt: hoursFromNow(60), lines: [{ productId: f.cam.productId, qty: 1, serialId: S1 }] });
      await expect(confirmRentalTx(tx, f.session, a.id)).rejects.toThrow(/maintenance hold/);
      const b = await f.book({ startAt: hoursFromNow(48), endAt: hoursFromNow(60), lines: [{ productId: f.cam.productId, qty: 1 }] });
      const [line] = await tx.execute<{ serial_id: number }>(sql`select serial_id::int from rental_lines where rental_id = ${b.id}`);
      expect(Number(line!.serial_id)).toBe(S2);
      // a hold over an existing booking is refused
      await expect(createHoldTx(tx, f.session, holdSchema.parse({ serialId: S2, startAt: hoursFromNow(50), reason: "x" }))).rejects.toThrow(/booked on/);
      await releaseHoldTx(tx, f.session, h.id);
      await confirmRentalTx(tx, f.session, a.id);
      // a hold from now: under maintenance, back in stock when released
      const now = await createHoldTx(tx, f.session, holdSchema.parse({ serialId: S1, startAt: hoursFromNow(100), reason: "service" }));
      await tx.execute(sql`update serial_holds set start_at = now() - interval '1 hour' where id = ${now.id}`);
      expect((await rentalDailyTx(tx, f.bid)).started).toBeGreaterThanOrEqual(1);
      expect(await f.serialStatus(S1)).toBe("under_maintenance");
      await releaseHoldTx(tx, f.session, now.id);
      expect(await f.serialStatus(S1)).toBe("in_stock");
    });
  });

  it("interim bill: the time so far is billed final; the draft bill carries the rest; the total never changes", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.book({ startAt: hoursFromNow(-240), endAt: hoursFromNow(480), lines: [{ productId: f.cam.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
      expect(Number((await doc(tx, r.id)).grand_total)).toBe(15000);
      const ib = await interimBillTx(tx, f.session, interimSchema.parse({ id: r.id }));
      expect(ib.total).toBe("5000.00");
      const [d] = await tx.execute<{ status: string; grand_total: string }>(sql`select status, grand_total from documents where id = ${ib.billId}`);
      expect(d).toMatchObject({ status: "final" });
      expect(Number((await doc(tx, r.id)).grand_total)).toBe(10000);
      await expect(interimBillTx(tx, f.session, interimSchema.parse({ id: r.id }))).rejects.toThrow(/Nothing new/);
      // extend: only the rest moves on the draft
      await extendTx(tx, f.session, extendSchema.parse({ id: r.id, endAt: hoursFromNow(504) }));
      expect(Number((await doc(tx, r.id)).grand_total)).toBe(10500);
    });
  });

  it("bulk: damaged qty on return is written off from the fleet stock", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(20), lines: [{ productId: f.chairs.productId, qty: 10 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
      const level = async () => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${f.chairs.variationId} and location_id = ${f.F}`))[0]?.q ?? 0);
      const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${r.id}`);
      await expect(takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: [{ bookingId: b!.id, condition: "damaged", badQty: 11 }] }))).rejects.toThrow(/can't be more/);
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: [{ bookingId: b!.id, condition: "damaged", badQty: 2, damageCharge: 100 }] }));
      expect(await level()).toBe(8);
      const [adj] = await tx.execute<{ n: number }>(sql`select count(*)::int n from documents where business_id = ${f.bid} and type = 'stock_adjustment' and meta ->> 'rentalId' = ${String(r.id)} and meta ->> 'reasonCode' = 'RENTAL_DAMAGE'`);
      expect(adj!.n).toBe(1);
    });
  });

  it("ID proof required: hand over is refused until the customer has one", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const strict = withSettings(f.session, { idProofRequired: true });
      const r = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(20), lines: [{ productId: f.chairs.productId, qty: 1 }] });
      await expect(handOverTx(tx, strict, handOverSchema.parse({ id: r.id }))).rejects.toThrow(/ID proof/);
      await tx.execute(sql`insert into attachments (business_id, entity, entity_id, kind, storage_key, file_name, content_type, size, created_by) values (${f.bid}, 'contact', ${f.C}, 'id_proof', 'k', 'id.jpg', 'image/jpeg', 10, ${f.U})`);
      await handOverTx(tx, strict, handOverSchema.parse({ id: r.id }));
    });
  });

  it("early return with the re-quote setting prices the line to the actual time", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const req = withSettings(f.session, { earlyReturn: "requote" });
      const r = await f.book({ startAt: hoursFromNow(-20), endAt: hoursFromNow(52), lines: [{ productId: f.chairs.productId, qty: 1 }] });
      await handOverTx(tx, req, handOverSchema.parse({ id: r.id }));
      const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${r.id}`);
      const res = await takeBackTx(tx, req, takeBackSchema.parse({ id: r.id, items: [{ bookingId: b!.id }] }));
      expect(res.items[0]!.early).toBe("40.00");
      expect(Number((await doc(tx, r.id)).grand_total)).toBe(20);
    });
  });

  it("public quote shows the figures; accepting records who and when, nothing else", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.save({ startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: f.chairs.productId, qty: 2 }] });
      const [o] = await tx.execute<{ public_token: string }>(sql`select public_token from rental_orders where id = ${r.id}`);
      expect(o!.public_token.startsWith(`${f.bid}-`)).toBe(true);
      const v = await publicRentalTx(tx, o!.public_token);
      expect(v?.totals.total).toBe("40.00");
      expect(v?.canAccept).toBe(true);
      expect(await publicRentalTx(tx, "nope")).toBeNull();
      await acceptQuoteTx(tx, { token: o!.public_token, name: "Asha" });
      expect((await acceptQuoteTx(tx, { token: o!.public_token, name: "Asha" })).already).toBe(true);
      const [after] = await tx.execute<{ status: string; quote_accepted_name: string }>(sql`select status, quote_accepted_name from rental_orders where id = ${r.id}`);
      expect(after).toMatchObject({ status: "draft", quote_accepted_name: "Asha" });
    });
  });

  it("reports: deposits held equals the open deposit payments; utilisation and charges add up", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.book({ startAt: hoursFromNow(-48), endAt: hoursFromNow(-24), lines: [{ productId: f.cam.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id, deposit: { paymentMethodId: f.CASH, amount: 2000 } }));
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)
      let rep = await rentalReportTx(tx, f.session, { from: today, to: today });
      expect(rep.deposits.find((d) => d.id === r.id)?.held).toBe("2000.00");
      expect(rep.overdue.some((o) => o.rentalId === r.id && Number(o.lateFee) > 0)).toBe(true);
      const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${r.id}`);
      await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: [{ bookingId: b!.id }] }));
      await settleTx(tx, f.session, settleSchema.parse({ id: r.id, useDeposit: true, refund: { paymentMethodId: f.CASH } }));
      rep = await rentalReportTx(tx, f.session, { from: today, to: today });
      expect(rep.deposits.find((d) => d.id === r.id)).toBeUndefined();
      expect(Number(rep.summary.lateFees)).toBeGreaterThan(0);
      expect(rep.utilisation.find((u) => u.productId === f.cam.productId)?.units).toBe(2);
    });
  });

  it("reports: only the user's own branches; reports over every branch or every branch ticked shows all", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.book({ startAt: hoursFromNow(-48), endAt: hoursFromNow(-24), lines: [{ productId: f.cam.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id, deposit: { paymentMethodId: f.CASH, amount: 2000 } }));
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
      const at = (ids: number[], keep: string[] = [], x: Partial<Session> = {}) => ({ ...f.session, ...x, locationIds: ids,
        permissions: new Set([...[...f.session.permissions].filter((k) => !["location.access_all", "report.view_all_locations"].includes(k)), ...keep]) }) as Session;
      const [other] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, name) values (${f.bid}, 'T-Other branch') returning id::int`);
      const see = async (s: Session) => {
        const rep = await rentalReportTx(tx, s, { from: today, to: today });
        return { held: rep.deposits.some((d) => d.id === r.id), late: rep.overdue.some((o) => o.rentalId === r.id), taken: Number(rep.summary.depositsTaken), units: rep.utilisation.find((u) => u.productId === f.cam.productId)?.units, serials: rep.unitUtilisation.filter((u) => u.productId === f.cam.productId).length };
      };
      const all = { held: true, late: true, units: 2, serials: 2 };
      const mine = await see(at([f.F]));
      expect(mine).toMatchObject(all); expect(mine.taken).toBeGreaterThanOrEqual(2000);
      expect(await see(at([other!.id]))).toEqual({ held: false, late: false, taken: 0, units: 0, serials: 0 });
      expect(await see(at([]))).toEqual({ held: false, late: false, taken: 0, units: 0, serials: 0 });
      expect(await see(at([other!.id], ["report.view_all_locations"]))).toMatchObject(all);
      expect(await see(at([other!.id], [], { everyLocation: true }))).toMatchObject(all);
    });
  });
});

// ───────────────────────────── monthly bills, add-ons on New rental, bulk partial return (docs/25 "Still open") ─────────────────────────────
run("rental — monthly bills, new-rental add-ons, partial return", () => {
  it("monthlyBillDue: the latest passed month boundary, after what is billed and before the end", () => {
    const start = new Date("2026-01-01T00:00:00Z");
    const r = { startAt: start, endAt: new Date(start.getTime() + 3.5 * MONTH_MS), billedUntil: null };
    expect(monthlyBillDue(r, new Date(start.getTime() + MONTH_MS - 1000))).toBeNull();
    expect(monthlyBillDue(r, new Date(start.getTime() + 1.2 * MONTH_MS))?.getTime()).toBe(start.getTime() + MONTH_MS);
    expect(monthlyBillDue(r, new Date(start.getTime() + 2.7 * MONTH_MS))?.getTime()).toBe(start.getTime() + 2 * MONTH_MS);
    expect(monthlyBillDue({ ...r, billedUntil: new Date(start.getTime() + 2 * MONTH_MS) }, new Date(start.getTime() + 2.7 * MONTH_MS))).toBeNull();
    // the last stretch goes on the final bill
    expect(monthlyBillDue({ ...r, endAt: new Date(start.getTime() + MONTH_MS) }, new Date(start.getTime() + 1.5 * MONTH_MS))).toBeNull();
  });

  it("the rental_daily job bills a monthly rental once per month, advance first; idempotent; off by setting; day-rate rentals untouched", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{rental}', coalesce(settings->'rental', '{}'::jsonb) - 'autoMonthlyBill') where id = ${f.bid}`);
      await tx.execute(sql`insert into rental_rates (business_id, product_id, tier, hours, price) values (${f.bid}, ${f.cam.productId}, 'month', 720, 9000)`);
      const H0 = -(30 * 24 + 80);
      const r = await f.book({ startAt: hoursFromNow(H0), endAt: hoursFromNow(1000), lines: [{ productId: f.cam.productId, qty: 1 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id, advance: { paymentMethodId: f.CASH, amount: 1000 } }));
      // a day-rate rental out just as long is not "monthly"
      const d = await f.book({ startAt: hoursFromNow(H0), endAt: hoursFromNow(1000), lines: [{ productId: f.chairs.productId, qty: 2 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: d.id }));
      const draftBefore = Number((await doc(tx, r.id)).grand_total);

      const run1 = await rentalDailyTx(tx, f.bid);
      expect(run1.monthlyBills).toBe(1);
      const ib = await tx.execute<{ document_id: number; period_end: Date; amount: string }>(sql`select document_id::int, period_end, amount from rental_interim_bills where rental_id = ${r.id}`);
      expect(ib.length).toBe(1);
      expect(Number(ib[0]!.amount)).toBe(9000);
      const [ro] = await tx.execute<{ start_at: Date; billed_until: Date }>(sql`select start_at, billed_until from rental_orders where id = ${r.id}`);
      expect(new Date(ro!.billed_until).getTime()).toBe(new Date(ro!.start_at).getTime() + MONTH_MS);
      const [bill] = await tx.execute<{ status: string; grand_total: string; paid_total: string }>(sql`select status, grand_total, paid_total from documents where id = ${ib[0]!.document_id}`);
      expect(bill).toMatchObject({ status: "final" });
      expect(Number(bill!.paid_total)).toBe(1000); // the advance went first
      expect(Number((await doc(tx, r.id)).grand_total)).toBe(draftBefore - 9000); // the draft carries the rest
      const [ev] = await tx.execute<{ note: string; user_id: number | null }>(sql`select note, user_id from rental_events where rental_id = ${r.id} and event = 'interim_billed'`);
      expect(ev!.note).toMatch(/Monthly bill \(automatic\)/);
      expect(ev!.user_id).toBeNull();
      expect((await tx.execute(sql`select 1 from rental_interim_bills where rental_id = ${d.id}`)).length).toBe(0);

      // a second run in the same month does nothing
      expect((await rentalDailyTx(tx, f.bid)).monthlyBills).toBe(0);
      expect((await tx.execute(sql`select 1 from rental_interim_bills where rental_id = ${r.id}`)).length).toBe(1);

      // a month later it bills the next month; with the setting off nothing happens
      await tx.execute(sql`update rental_orders set start_at = start_at - interval '720 hours', billed_until = billed_until - interval '720 hours' where id = ${r.id}`);
      await tx.execute(sql`update rental_lines set start_at = start_at - interval '720 hours' where rental_id = ${r.id}`);
      await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{rental,autoMonthlyBill}', 'false'::jsonb) where id = ${f.bid}`);
      expect((await rentalDailyTx(tx, f.bid)).monthlyBills).toBe(0);
      await tx.execute(sql`update businesses set settings = jsonb_set(settings, '{rental,autoMonthlyBill}', 'true'::jsonb) where id = ${f.bid}`);
      expect((await rentalDailyTx(tx, f.bid)).monthlyBills).toBe(1);
      expect((await tx.execute(sql`select 1 from rental_interim_bills where rental_id = ${r.id}`)).length).toBe(2);
    });
  });

  it("add-ons picked on the New rental screen: priced by the server, on the quote and the bill", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const lens = await saveAddonTx(tx, f.session, addonSchema.parse({ productId: f.cam.productId, name: "T-Lens2", pricing: "tier", tierPrices: { day: 50 } }));
      const bag = await saveAddonTx(tx, f.session, addonSchema.parse({ name: "T-Bag2", pricing: "flat", flatPrice: 30 }));
      const base = { contactId: f.C, locationId: f.F, startAt: hoursFromNow(24), endAt: hoursFromNow(48), lines: [{ productId: f.cam.productId, qty: 1 }] };
      const q = await quoteTx(tx, f.session, quoteSchema.parse({ ...base, addons: [{ addonId: lens.id }, { addonId: bag.id, qty: 2 }] }));
      expect(q.addons.map((a) => a.amount)).toEqual(["50.00", "60.00"]);
      expect(q.totals.total).toBe("610.00");
      // a typed one-off needs rental.edit_price; an add-on for an item not on the rental is refused
      await expect(saveRentalTx(tx, f.without("rental.edit_price"), saveRentalSchema.parse({ ...base, addons: [{ name: "Cable", price: 10 }] }))).rejects.toThrow(/edit_price/);
      const lensChair = await saveAddonTx(tx, f.session, addonSchema.parse({ productId: f.chairs.productId, name: "T-Cushion", pricing: "flat", flatPrice: 5 }));
      await expect(quoteTx(tx, f.session, quoteSchema.parse({ ...base, addons: [{ addonId: lensChair.id }] }))).rejects.toThrow(/not on this rental/);
      const r = await saveRentalTx(tx, f.session, saveRentalSchema.parse({ ...base, addons: [{ addonId: lens.id }, { addonId: bag.id, qty: 2 }, { name: "Cable", price: 10 }] }));
      await confirmRentalTx(tx, f.session, r.id);
      const lines = await f.billLines(r.id);
      expect(lines.find((l) => l.description.startsWith("Add-on — T-Lens2"))?.total).toBe(50);
      expect(lines.find((l) => l.description.startsWith("Add-on — T-Bag2"))?.total).toBe(60);
      expect(lines.find((l) => l.description.startsWith("Add-on — Cable"))?.total).toBe(10);
      const [ev] = await tx.execute<{ note: string }>(sql`select note from rental_events where rental_id = ${r.id} and event = 'created'`);
      expect(ev!.note).toMatch(/Add-ons: T-Lens2, T-Bag2 × 2, Cable/);
    });
  });

  it("bulk partial return: 4 of 10 back (1 damaged, written off), 6 stay out; the rest later", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const onHand = async () => Number((await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_on_hand), 0) q from stock_levels where variation_id = ${f.chairs.variationId} and location_id = ${f.F}`))[0]!.q);
      const r = await f.book({ startAt: hoursFromNow(-2), endAt: hoursFromNow(20), lines: [{ productId: f.chairs.productId, qty: 10 }] });
      await handOverTx(tx, f.session, handOverSchema.parse({ id: r.id }));
      const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${r.id}`);
      await expect(takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: [{ bookingId: b!.id, qty: 11 }] }))).rejects.toThrow(/only 10 are out/);
      const res = await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: [{ bookingId: b!.id, qty: 4, condition: "damaged", badQty: 1 }] }));
      expect(res.allBack).toBe(false);
      const bs = await tx.execute<{ status: string; qty: string; bad_qty: string }>(sql`select status, qty, bad_qty from rental_bookings where rental_id = ${r.id} order by id`);
      expect(bs.map((x) => [x.status, Number(x.qty), Number(x.bad_qty)])).toEqual([["returned", 4, 1], ["out", 6, 0]]);
      expect(await onHand()).toBe(9); // the damaged one is written off from the fleet
      const [ro] = await tx.execute<{ status: string }>(sql`select status from rental_orders where id = ${r.id}`);
      expect(ro!.status).toBe("out");
      // what came back is free again: 9 on hand − 6 still out = 3
      const now = { startAt: hoursFromNow(1), endAt: hoursFromNow(10) };
      const four = await f.save({ ...now, lines: [{ productId: f.chairs.productId, qty: 4 }] });
      await expect(confirmRentalTx(tx, f.session, four.id)).rejects.toThrow(/only 3 free/);
      await f.book({ ...now, lines: [{ productId: f.chairs.productId, qty: 3 }] });
      // the rest come back
      const [rest] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${r.id} and status = 'out'`);
      const done = await takeBackTx(tx, f.session, takeBackSchema.parse({ id: r.id, items: [{ bookingId: rest!.id }] }));
      expect(done.allBack).toBe(true);
      expect(await onHand()).toBe(9);
    });
  });

  it("a booked rental's deposit: UPI needs an account; refundable before handover; held money is not paid on the customer's dues", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [upi] = await tx.execute<{ id: number }>(sql`insert into payment_methods (business_id, name, kind, code) values (${f.bid}, 'T-UPI', 'upi', ${"tupi" + Math.floor(Math.random() * 1e6)}) returning id::int`);
      const [acc] = await tx.execute<{ id: number }>(sql`insert into payment_accounts (business_id, name) values (${f.bid}, 'T-Savings') returning id::int`);
      const UPI = Number(upi!.id), ACC = Number(acc!.id);
      const gl = async (k: string) => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum(g.amt), 0)::text v from ${glSql(f.bid)} g where g.key = ${k}`))[0]!.v);
      const rental = async (id: number) => (await tx.query.rentalOrders.findFirst({ where: (r, { eq }) => eq(r.id, id) }))!;
      const custBefore = await gl(`contact:${f.C}`), heldBefore = await gl("sys:deposits_held");

      // 1. UPI with no default account and none picked is refused; picked, it lands in that account
      const a = await f.book({ startAt: hoursFromNow(48), endAt: hoursFromNow(72), lines: [{ productId: f.cam.productId, qty: 1, serialId: f.serialIds[0] }] });
      await expect(collectTx(tx, f.session, collectSchema.parse({ id: a.id, kind: "deposit", money: { paymentMethodId: UPI, amount: 500 } }))).rejects.toThrow(/Pick the account/);
      await collectTx(tx, f.session, collectSchema.parse({ id: a.id, kind: "deposit", money: { paymentMethodId: UPI, accountId: ACC, amount: 500 } }));
      expect(await gl(`account:${ACC}`)).toBe(500);
      // 3. a held deposit is the shop's liability, not money paid on the customer's account
      expect(await gl("sys:deposits_held")).toBe(heldBefore - 500);
      expect(await gl(`contact:${f.C}`)).toBe(custBefore);
      // …and the account balance (sale screen / POS / credit limit) agrees with the statement while it is held
      const bal = async () => Number((await tx.execute<{ v: string }>(sql`select ${customerBalanceSql(f.C)}::text v`))[0]!.v);
      expect(await bal()).toBe(Number((await contactLedger(tx, f.C, "customer")).closing));
      expect(await bal()).toBe(custBefore);

      // 2. before handover the whole deposit is owed back and Refund works; cancel then goes through
      expect((await owedTx(tx, f.bid, await rental(a.id))).deposit).toBe("500.00");
      await refundRentalTx(tx, f.session, refundSchema.parse({ id: a.id, to: "cash", paymentMethodId: UPI, accountId: ACC }));
      expect((await moneyOf(tx, f.bid, await rental(a.id))).held).toBe("0.00");
      expect(await gl("sys:deposits_held")).toBe(heldBefore);
      expect(await gl(`account:${ACC}`)).toBe(0);
      await cancelRentalTx(tx, f.session, cancelSchema.parse({ id: a.id, reason: "not needed" }));

      // a held deposit no longer blocks cancel: with a fee it pays the fee, the rest stays owed back
      const b = await f.book({ startAt: hoursFromNow(100), endAt: hoursFromNow(120), lines: [{ productId: f.cam.productId, qty: 1, serialId: f.serialIds[1] }] });
      await collectTx(tx, f.session, collectSchema.parse({ id: b.id, kind: "deposit", money: { paymentMethodId: f.CASH, amount: 500 } }));
      await cancelRentalTx(tx, f.session, cancelSchema.parse({ id: b.id, reason: "changed plans", charge: "fee", fee: 200 }));
      const rb = await rental(b.id);
      const [bill] = await tx.execute<{ grand_total: string; paid_total: string }>(sql`select grand_total, paid_total from documents where id = ${rb.saleDocumentId}`);
      expect(Number(bill!.grand_total)).toBe(200);
      expect(Number(bill!.paid_total)).toBe(200);
      expect((await owedTx(tx, f.bid, rb)).deposit).toBe("300.00");
      // books: 200 of the deposit paid the fee bill (customer square), 300 still held for them; the statement agrees
      expect(await gl(`contact:${f.C}`)).toBe(custBefore);
      expect(await gl("sys:deposits_held")).toBe(heldBefore - 300);
      expect(Number((await contactLedger(tx, f.C, "customer")).closing)).toBe(custBefore);
      expect(await bal()).toBe(custBefore);
    });
  });
});
