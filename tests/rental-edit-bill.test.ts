import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { receiveStock } from "../src/lib/services/stock";
import { walletBalance } from "../src/lib/services/customer-balance";
import { confirmRentalTx, handOverSchema, handOverTx, moneyOf, saveRentalSchema, saveRentalTx, settleSchema, settleTx, takeBackSchema, takeBackTx } from "../src/lib/services/rental";
import { interimBillTx, interimSchema } from "../src/lib/services/rental-extras";
import { owedTx, refundRentalTx, refundSchema, rentalLedgerTx, ledgerTotals } from "../src/lib/services/rental-desk";
import { editRentalBill, editRentalBillSchema, previewRentalBillEdit } from "../src/lib/services/rental-bill-edit";

/** Edit bill on a billed rental (docs/modules/rental.md §Edit bill): rent, late fee, damage, discount; deposits and advances follow. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const H = 3600000;
const at = (h: number) => new Date(Date.now() + h * H);

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx); await expectContactBooks(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

/** One camera at 500 a day, 2 days = 1,000 rent, deposit 2,000; `bill()` takes it all the way to billed. */
async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
  const F = await one(sql`insert into locations (business_id, code, name, is_rental_fleet) values (${bid}, ${"RE" + Math.floor(Math.random() * 1e6)}, 'Rental fleet', true) returning id`);
  const U = await one(sql`select id from users where business_id = ${bid} order by id limit 1`);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, U) }))!;
  const CASH = await one(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const C = await one(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'T-Renter', '9000077771') returning id`);
  const unit = await one(sql`select id from units where business_id = ${bid} limit 1`);
  const all = new Set(PERMISSIONS.map((p) => p.key));
  const mk = (perms: Set<string>, days?: number) => ({ user: { ...userRow, maxSalesDiscountPercent: null, maxRefundAmount: null }, business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), rental: true }, settings: { ...(business.settings ?? {}), rental: { graceMinutes: 30 } } }, permissions: perms, denied: new Set<string>(), locationIds: [F], ...(days === undefined ? {} : { editDays: days }) }) as unknown as Session;
  const session = mk(all);
  const without = (...keys: string[]) => mk(new Set([...all].filter((k) => !keys.includes(k))));

  const P = await one(sql`insert into products (business_id, name, sku, unit_id, enable_serial_numbers, is_rentable, rental_tracking, rental_deposit) values (${bid}, 'T-Cam', ${"TC" + Math.floor(Math.random() * 1e9)}, ${unit}, true, true, 'unit', 2000) returning id`);
  const V = await one(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${P}, ${"TCv" + Math.floor(Math.random() * 1e9)}) returning id`);
  await tx.execute(sql`insert into rental_rates (business_id, product_id, tier, hours, price) values (${bid}, ${P}, 'day', 24, 500)`);
  const SN = "RE" + Math.floor(Math.random() * 1e12);
  const d = await one(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${F}, 'purchase', 'received', now(), ${U}) returning id`);
  const l = await one(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d}, 1, ${P}, ${V}, 1) returning id`);
  await receiveStock(tx, { businessId: bid, locationId: F, variationId: V, productId: P, documentId: d, documentLineId: l, movedAt: new Date(), createdBy: U, type: "purchase", qty: 1, unitCost: 1000, serials: [{ number: SN }] });
  const serialId = await one(sql`select id from product_serials where business_id = ${bid} and serial_number = ${SN}`);

  const pay = (amount: number) => ({ paymentMethodId: CASH, amount });
  const out = async (o: { deposit?: number; advance?: number; start?: Date; end?: Date } = {}) => {
    const r = await saveRentalTx(tx, session, saveRentalSchema.parse({ contactId: C, locationId: F, startAt: o.start ?? at(-48), endAt: o.end ?? new Date(Date.now() + 600000 - 0), lines: [{ productId: P, qty: 1, serialId, priceOverride: 1000, overrideReason: "agreed" }] }));
    await confirmRentalTx(tx, session, r.id);
    await handOverTx(tx, session, handOverSchema.parse({ id: r.id, deposit: o.deposit ? pay(o.deposit) : null, advance: o.advance ? pay(o.advance) : null }));
    return r.id;
  };
  const back = async (id: number, damage = 0) => {
    const [b] = await tx.execute<{ id: number }>(sql`select id::int from rental_bookings where rental_id = ${id}`);
    await takeBackTx(tx, session, takeBackSchema.parse({ id, items: [{ bookingId: b!.id, condition: damage ? "damaged" : "good", damageCharge: damage }] }));
  };
  const line = async (id: number) => (await tx.execute<{ id: number; rent: string; late: string; damage: string }>(sql`select id::int, rent_amount::text rent, late_fee::text late, damage_charge::text damage from rental_lines where rental_id = ${id}`))[0]!;
  const input = async (id: number, o: Record<string, unknown> & { rent?: number; lateFee?: number; damage?: number } = {}) => {
    const x = await line(id); const { rent, lateFee, damage, ...rest } = o;
    return editRentalBillSchema.parse({ id, note: "typed wrong", lines: [{ lineId: x.id, rent: rent ?? Number(x.rent), lateFee: lateFee ?? Number(x.late), damage: damage ?? Number(x.damage) }], ...rest });
  };
  const state = async (id: number) => {
    const [r] = await tx.execute<{ status: string; closed_at: string | null; total: string; paid: string; sale: number; doc_no: string; agent: number | null }>(sql`select r.status, r.closed_at::text, d.grand_total::text total, d.paid_total::text paid, d.id::int sale, d.doc_no, d.commission_agent_id::int agent from rental_orders r join documents d on d.id = r.sale_document_id where r.id = ${id}`);
    const m = await moneyOf(tx, bid, { id, saleDocumentId: Number(r!.sale) });
    return { status: r!.status, closed: r!.closed_at != null, total: Number(r!.total), paid: Number(r!.paid), docNo: r!.doc_no, held: Number(m.held), sale: Number(r!.sale) };
  };
  const net = async (id: number) => Number(ledgerTotals(await rentalLedgerTx(tx, bid, { id, saleDocumentId: (await state(id)).sale })).net);
  return { bid, F, C, CASH, session, without, mk, all, pay, out, back, input, state, net, line };
}

run("rental Edit bill", () => {
  it("damage charged by mistake and paid from the deposit: the deposit is held again, then refunded and the rental closes", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const id = await f.out({ deposit: 2000, advance: 1000 });
      await f.back(id, 500);
      await settleTx(tx, f.session, settleSchema.parse({ id, useDeposit: true, refund: { paymentMethodId: f.CASH } }));
      const before = await f.state(id);
      expect(before).toMatchObject({ status: "closed", total: 1500, paid: 1500, held: 0 });
      const wallet = Number(await walletBalance(tx, f.C));

      const p = await previewRentalBillEdit(tx, f.session, await f.input(id, { damage: 0 }));
      expect(p).toMatchObject({ changed: true, was: "1500.00", total: "1000.00", over: "500.00", overDeposit: "500.00", overAdvance: "0.00", due: "0.00" });
      expect(await f.state(id)).toEqual(before); // the preview writes nothing

      const r = await editRentalBill(tx, f.session, await f.input(id, { damage: 0 }));
      expect(r).toMatchObject({ docNo: before.docNo, total: "1000.00", depositHeld: "500.00", kept: "0.00", refunded: "0.00", due: "0.00" });
      expect(await f.state(id)).toMatchObject({ status: "returned", closed: false, total: 1000, paid: 1000, held: 500, docNo: before.docNo });
      expect(Number(await walletBalance(tx, f.C))).toBe(wallet); // a deposit is never wallet money
      const [ro] = await tx.select().from(schema.rentalOrders).where(sql`id = ${id}`);
      expect(await owedTx(tx, f.bid, ro!)).toMatchObject({ deposit: "500.00", advance: "0.00" });
      const back = await refundRentalTx(tx, f.session, refundSchema.parse({ id, to: "cash", paymentMethodId: f.CASH }));
      expect(back).toMatchObject({ fromDeposit: "500.00", closed: true });
      expect(await f.state(id)).toMatchObject({ status: "closed", held: 0 });
      expect(await f.net(id)).toBe(1000);
    });
  });

  it("give back now: the deposit part and the rest both go out, and the rental stays closed", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const id = await f.out({ deposit: 300, advance: 1000 });
      await f.back(id, 500);
      await settleTx(tx, f.session, settleSchema.parse({ id, useDeposit: true, payments: [f.pay(200)] }));
      expect(await f.state(id)).toMatchObject({ status: "closed", total: 1500, paid: 1500, held: 0 });
      const wallet = Number(await walletBalance(tx, f.C));
      const input = await f.input(id, { damage: 0, rent: 700, giveBack: { paymentMethodId: f.CASH } });
      await expect(tx.transaction((t) => editRentalBill(t, f.without("rental.deposit_refund"), input))).rejects.toThrow(/deposit_refund/);
      await expect(tx.transaction((t) => editRentalBill(t, f.without("payment.refund"), input))).rejects.toThrow(/payment\.refund/);
      const r = await editRentalBill(tx, f.session, input);
      expect(r).toMatchObject({ total: "700.00", refunded: "800.00", depositHeld: "0.00", kept: "0.00", due: "0.00" });
      expect(await f.state(id)).toMatchObject({ status: "closed", total: 700, paid: 700, held: 0 });
      expect(Number(await walletBalance(tx, f.C))).toBe(wallet);
      expect(await f.net(id)).toBe(700); // what came in less what went out is the bill
      const m = await moneyOf(tx, f.bid, { id, saleDocumentId: (await f.state(id)).sale });
      expect(m.advanceLeft).toBe("0.00");
    });
  });

  it("no deposit used: the difference is kept as advance, and pays the bill when it goes up again", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const id = await f.out({ advance: 1000 });
      await f.back(id);
      await settleTx(tx, f.session, settleSchema.parse({ id, useDeposit: false }));
      const wallet = Number(await walletBalance(tx, f.C));
      const r = await editRentalBill(tx, f.session, await f.input(id, { discount: { type: "percentage", value: 10 } }));
      expect(r).toMatchObject({ total: "900.00", kept: "100.00", refunded: "0.00" });
      expect(Number(await walletBalance(tx, f.C))).toBe(wallet + 100);
      expect(await f.state(id)).toMatchObject({ status: "closed", total: 900, paid: 900 });
      const up = await f.input(id, { discount: { type: "fixed", value: 0 }, useAdvance: true });
      expect(await previewRentalBillEdit(tx, f.session, up)).toMatchObject({ total: "1000.00", short: "100.00", fromAdvance: "100.00", due: "0.00" });
      // nothing is left due, so no right to sell on credit is needed
      await editRentalBill(tx, f.without("sale.credit_sale"), up);
      expect(await f.state(id)).toMatchObject({ total: 1000, paid: 1000 });
      expect(Number(await walletBalance(tx, f.C))).toBe(wallet);
    });
  });

  it("a higher total takes the deposit still held (partly used on this bill already), then money, or stays due", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const id = await f.out({ deposit: 2000, advance: 1000 });
      await f.back(id, 500);
      await settleTx(tx, f.session, settleSchema.parse({ id, useDeposit: true })); // 500 used, 1,500 still held
      expect(await f.state(id)).toMatchObject({ status: "returned", held: 1500, paid: 1500 });
      // not without the right to use the deposit
      expect(await previewRentalBillEdit(tx, f.without("rental.deposit_apply"), await f.input(id, { damage: 800, useDeposit: true }))).toMatchObject({ due: "300.00", fromDeposit: "0.00", deposit: "0.00" });
      await editRentalBill(tx, f.without("sale.credit_sale"), await f.input(id, { damage: 800, useDeposit: true }));
      expect(await f.state(id)).toMatchObject({ status: "returned", total: 1800, paid: 1800, held: 1200 });
      // all of it used up closes the rental; the rest is collected and what isn't collected stays due
      const more = await f.input(id, { damage: 800, lateFee: 1500, useDeposit: true });
      expect(await previewRentalBillEdit(tx, f.session, more)).toMatchObject({ total: "3300.00", fromDeposit: "1200.00", due: "300.00" });
      await expect(tx.transaction((t) => editRentalBill(t, f.without("sale.credit_sale"), more))).rejects.toThrow(/credit_sale/);
      await expect(tx.transaction(async (t) => editRentalBill(t, f.session, { ...more, payments: (await f.input(id, { payments: [f.pay(301)] })).payments }))).rejects.toThrow(/Only 300\.00/);
      const r = await editRentalBill(tx, f.session, await f.input(id, { damage: 800, lateFee: 1500, useDeposit: true, payments: [f.pay(100)] }));
      expect(r).toMatchObject({ total: "3300.00", due: "200.00" });
      expect(await f.state(id)).toMatchObject({ status: "closed", paid: 3100, held: 0 });
      const [b] = await tx.execute<{ late: string }>(sql`select sum(late_fee)::text late from rental_bookings where rental_id = ${id}`);
      expect(Number(b!.late)).toBe(1500); // the bookings follow the line
    });
  });

  it("rent on an interim bill can't be taken back on the last bill", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const id = await f.out({ start: at(-48), end: at(48) });
      await interimBillTx(tx, f.session, interimSchema.parse({ id, payments: [] }));
      const [x] = await tx.execute<{ billed: string }>(sql`select billed_rent::text billed from rental_lines where rental_id = ${id}`);
      const billed = Number(x!.billed);
      expect(billed).toBeGreaterThan(0);
      await f.back(id);
      await settleTx(tx, f.session, settleSchema.parse({ id }));
      await expect(tx.transaction(async (t) => editRentalBill(t, f.session, await f.input(id, { rent: billed - 1 })))).rejects.toThrow(/interim bills/);
      const r = await editRentalBill(tx, f.session, await f.input(id, { rent: billed + 50 }));
      expect(new Decimal(r.total).toNumber()).toBe(50);
    });
  });

  it("rights, the edit limit, the reason and a rental not billed yet", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const id = await f.out({ advance: 1000 });
      await f.back(id);
      const no = async (s: Session, o: Parameters<typeof f.input>[1], re: RegExp) => expect(tx.transaction(async (t) => editRentalBill(t, s, await f.input(id, o)))).rejects.toThrow(re);
      await no(f.session, { rent: 900 }, /not billed yet/);
      await settleTx(tx, f.session, settleSchema.parse({ id }));
      await no(f.without("sale.update"), { rent: 900 }, /sale\.update/);
      await no(f.without("rental.edit_price"), { rent: 900 }, /rental\.edit_price/);
      await no(f.without("rental.waive_late_fee"), { lateFee: 5 }, /waive_late_fee/);
      await no(f.without("rental.charge_damage"), { damage: 5 }, /charge_damage/);
      await no(f.without("rental.discount", "rental.edit_price"), { discount: { type: "fixed", value: 5 } }, /rental\.discount/);
      await no(f.session, {}, /Nothing was changed/);
      await no(f.session, { rent: 900, note: "" }, /Say why/);
      await no(f.session, { discount: { type: "percentage", value: 101 } }, /100%/);
      await no(f.mk(f.all, 0), { rent: 900 }, /turned off/);
      await tx.execute(sql`update documents set finalised_at = now() - interval '10 days' where id = ${(await f.state(id)).sale}`);
      await no(f.mk(f.all, 5), { rent: 900 }, /5 days/);
      await editRentalBill(tx, f.mk(f.all, 30), await f.input(id, { rent: 900 }));
      expect(await f.state(id)).toMatchObject({ total: 900 });
    });
  });
});
