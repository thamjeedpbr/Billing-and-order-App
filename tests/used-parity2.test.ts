import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { stockDrift, type Tx } from "../src/lib/services/stock";
import { buyDeviceTx, buySchema, buyerReturnSchema, buyerReturnTx, cleanDeviceFilter, getDevice, listDevices, paySellerSchema, paySellerTx, returnSchema, returnToSellerTx, type DeviceFilter } from "../src/lib/services/used-devices";
import { devicePayments, deviceReturns, reverseReturnSchema, reverseUsedReturnTx, setSellerIdVerifiedTx } from "../src/lib/services/used-devices-money";
import { phonesReport, usedDues } from "../src/lib/services/used-devices-reports";
import { usedReportTable } from "../src/lib/services/used-devices-report-table";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { DEFAULT_SETTINGS } from "../src/lib/services/used-devices-config";
import { fillTemplate, shareTemplatesOf, SHARE_DEFAULTS } from "../src/lib/share-templates";
import { toCsv } from "../src/lib/reports/format";

/**
 * Used phones round 2 (modules/used-devices.md): the list's payment states and filters, the Payments card, reversing a
 * return from the phone's page, the seller's restocking fee, "ID verified", and the phones / dues reports.
 * Each test runs in a rolled-back transaction against TEST_DATABASE_URL.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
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

function imei(): string {
  const body = "35" + Array.from({ length: 12 }, () => Math.floor(Math.random() * 10)).join("");
  let sum = 0;
  for (let i = 0; i < 14; i++) { let d = Number(body[13 - i]); if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } sum += d; }
  return body + String((10 - (sum % 10)) % 10);
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
  const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
  const base = {
    user: { ...userRow, maxSalesDiscountPercent: null },
    business: { ...business, transactionEditDays: 30, enabledModules: { ...(business.enabledModules ?? {}), used_devices: true }, settings: { ...(business.settings ?? {}), used_devices: { ...DEFAULT_SETTINGS, idRequired: false } }, supplierBillRequired: false },
    denied: new Set<string>(), locationIds: [Number(loc!.id)],
  };
  const session = { ...base, permissions: new Set(PERMISSIONS.map((p) => p.key)) } as unknown as Session;
  /** the same user without some keys */
  const without = (...keys: string[]) => ({ ...base, permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => !keys.includes(k))) }) as unknown as Session;
  const L = Number(loc!.id), cashId = Number(cash!.id);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day
  const brand = "P2Brand" + Math.floor(Math.random() * 1e6);
  const buy = (over: Record<string, unknown> = {}) => buySchema.parse({
    locationId: L, docDate: today, imei: imei(), brand, model: "X 12", storage: "128GB", colour: "Black", batteryHealth: 88,
    included: ["box"], condition: {}, seller: { name: "Ravi Seller", mobile: "98" + Math.floor(1e7 + Math.random() * 9e7) },
    idProofType: "Aadhaar", idProofNumber: "1234 5678 9012", declaration: true, price: 10000,
    pay: { amount: 10000, paymentMethodId: cashId, accountId: null }, listed: true, marginScheme: false, ...over,
  });
  const customer = async (name = "Meera Buyer") => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, first_name, display_name, mobile) values (${business.id}, 'customer', ${name}, ${name}, ${"+9197" + Math.floor(1e7 + Math.random() * 9e7)}) returning id`))[0]!.id);
  /** sell the phone on a bill: `pay` of `price` now, the rest on the customer's account */
  const sell = async (serialId: number, price: number, pay: number, contactId: number | null = null) => {
    const [ps] = await tx.execute<{ variation_id: number; serial_number: string }>(sql`select variation_id::int as variation_id, serial_number from product_serials where id = ${serialId}`);
    return saveSaleTx(tx, session, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId, locationId: L, docDate: null,
      lines: [{ variationId: ps!.variation_id, quantity: 1, unitPrice: price, priceMode: "inclusive", serials: [ps!.serial_number], taxCategoryId: null }], payments: pay > 0 ? [{ paymentMethodId: cashId, accountId: null, amount: pay }] : [] }));
  };
  const list = (s: Session, over: Partial<DeviceFilter> & Record<string, unknown>) => listDevices(tx, s, cleanDeviceFilter({ q: brand, ...over }));
  return { session, without, L, bid: Number(business.id), today, buy, cash: cashId, customer, sell, list, brand };
}

run("used phones round 2", () => {
  it("list: seller and buyer payment states, the filters, and what each permission hides", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const unpaid = await buyDeviceTx(tx, f.session, f.buy({ pay: null }));
      const part = await buyDeviceTx(tx, f.session, f.buy({ pay: { amount: 4000, paymentMethodId: f.cash, accountId: null } }));
      const paid = await buyDeviceTx(tx, f.session, f.buy());

      const all = await f.list(f.session, { tab: "in_stock" });
      const row = (id: number) => all.rows.find((r) => r.serialId === id)!;
      expect(all.total).toBe(3);
      expect(row(unpaid.serialId).seller).toMatchObject({ name: "Ravi Seller", pay: "unpaid" });
      expect(row(unpaid.serialId).buy).toEqual({ total: "10000.00", paid: "0.00", due: "10000.00" });
      expect(row(part.serialId).seller!.pay).toBe("part");
      expect(row(part.serialId).sellerDue).toBe("6000.00");
      expect(row(paid.serialId).seller!.pay).toBe("paid");
      expect(row(paid.serialId).sale).toBeNull();

      const ids = async (over: Record<string, unknown>) => (await f.list(f.session, { tab: "in_stock", ...over })).rows.map((r) => r.serialId).sort();
      expect(await ids({ sellerPay: "unpaid" })).toEqual([unpaid.serialId]);
      expect(await ids({ sellerPay: "part" })).toEqual([part.serialId]);
      expect(await ids({ sellerPay: "paid" })).toEqual([paid.serialId]);
      expect(await ids({ due: "1" })).toEqual([unpaid.serialId, part.serialId].sort()); // the old "Seller unpaid" link
      expect(await ids({ sellerPay: "nonsense" })).toHaveLength(3);

      // sold: one bill paid in full (walk-in), one part paid, one nothing paid (a customer's account)
      const cust = await f.customer();
      await f.sell(paid.serialId, 12000, 12000);
      const billPart = await f.sell(part.serialId, 12000, 5000, cust);
      await f.sell(unpaid.serialId, 12000, 0, cust);
      const sold = await f.list(f.session, { tab: "sold" });
      const s = (id: number) => sold.rows.find((r) => r.serialId === id)!.sale!;
      expect(s(paid.serialId)).toMatchObject({ pay: "paid", due: "0.00", walkIn: true, name: null });
      expect(s(part.serialId)).toMatchObject({ pay: "part", due: "7000.00", walkIn: false, name: "Meera Buyer", contactId: cust, docId: billPart.id });
      expect(s(unpaid.serialId)).toMatchObject({ pay: "unpaid", due: "12000.00" });
      const soldIds = async (over: Record<string, unknown>) => (await f.list(f.session, { tab: "sold", ...over })).rows.map((r) => r.serialId);
      expect(await soldIds({ buyerPay: "owes" })).toEqual([unpaid.serialId]);
      expect(await soldIds({ buyerPay: "part" })).toEqual([part.serialId]);
      expect(await soldIds({ buyerPay: "paid" })).toEqual([paid.serialId]);
      expect(await soldIds({ buyerPay: "part", sellerPay: "paid" })).toEqual([]);
      // a buyer filter only ever finds sold phones
      expect((await f.list(f.session, { tab: "in_stock", buyerPay: "paid" })).total).toBe(0);

      // permissions: no seller without view_seller; no price without view_buy_price (the state stays with the seller)
      const noSeller = (await f.list(f.without("used_devices.view_seller"), { tab: "sold" })).rows.find((r) => r.serialId === part.serialId)!;
      expect(noSeller.seller).toBeNull();
      expect(noSeller.buy).not.toBeNull();
      const noPrice = (await f.list(f.without("used_devices.view_buy_price"), { tab: "sold" })).rows.find((r) => r.serialId === part.serialId)!;
      expect(noPrice.buy).toBeNull(); expect(noPrice.cost).toBeNull();
      expect(noPrice.seller).toMatchObject({ pay: "part" });
      expect(noPrice.sellerDue).toBe("6000.00"); // may pay the seller (used_devices.buy)
      const viewer = (await f.list(f.without("used_devices.view_buy_price", "used_devices.buy"), { tab: "sold" })).rows.find((r) => r.serialId === part.serialId)!;
      expect(viewer.sellerDue).toBeNull();
    });
  });

  it("payments card: every payment to the seller and from the buyer, with paid / pending totals", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const b = await buyDeviceTx(tx, f.session, f.buy({ pay: { amount: 4000, paymentMethodId: f.cash, accountId: null, referenceNo: "UPI-111", note: "advance" } }));
      await paySellerTx(tx, f.session, paySellerSchema.parse({ serialId: b.serialId, amount: 2500, paymentMethodId: f.cash, referenceNo: "CHQ-9" }));
      let d = (await getDevice(tx, f.session, b.serialId))!;
      let pay = await devicePayments(tx, f.session, { purchaseId: d.purchaseId, saleDocId: d.sale?.docId ?? null });
      expect(pay.buyer).toBeNull();
      expect(pay.seller).toMatchObject({ total: "10000.00", paid: "6500.00", due: "3500.00", state: "part", credit: "0.00" });
      expect(pay.seller!.rows.map((r) => [r.amount, r.referenceNo])).toEqual([["4000.00", "UPI-111"], ["2500.00", "CHQ-9"]]);
      expect(pay.seller!.rows[0]!.note).toMatch(/Used phone \d{15} — advance/);
      expect(pay.seller!.rows[0]!.method).toBeTruthy();
      expect(pay.seller!.rows[0]!.by).toBeTruthy();

      const cust = await f.customer();
      const inv = await f.sell(b.serialId, 12000, 5000, cust);
      d = (await getDevice(tx, f.session, b.serialId))!;
      expect(d.sale).toMatchObject({ docId: inv.id, contactId: cust, total: "12000.0000", paid: "5000.0000" });
      expect(d.sale!.publicId).toBeTruthy();
      pay = await devicePayments(tx, f.session, { purchaseId: d.purchaseId, saleDocId: d.sale!.docId });
      expect(pay.buyer).toMatchObject({ docId: inv.id, total: "12000.00", paid: "5000.00", due: "7000.00", state: "part" });
      expect(pay.buyer!.rows).toHaveLength(1);
      expect(pay.buyer!.rows[0]!.amount).toBe("5000.00");

      // the seller's side is money: hidden without view_buy_price and buy; the buyer's side stays
      const viewer = await devicePayments(tx, f.without("used_devices.view_buy_price", "used_devices.buy"), { purchaseId: d.purchaseId, saleDocId: d.sale!.docId });
      expect(viewer.seller).toBeNull();
      expect(viewer.buyer).not.toBeNull();
    });
  });

  it("reverse a buyer return from the phone: sold again, refund voided, the bill as it was; wallet money is taken back", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const other = await buyDeviceTx(tx, f.session, f.buy({ price: 7000 })); // an older phone of the same product, still in stock
      const b = await buyDeviceTx(tx, f.session, f.buy());
      const cust = await f.customer();
      const inv = await f.sell(b.serialId, 12000, 12000, cust);
      const number = (await getDevice(tx, f.session, b.serialId))!.imei;

      // 1) cash back with a fee, then reversed
      const r = await buyerReturnTx(tx, f.session, buyerReturnSchema.parse({ serialId: b.serialId, restockingFee: 500, refundTo: "cash", paymentMethodId: f.cash, relist: true, condition: "damaged", note: "Screen flickers" }));
      let rets = await deviceReturns(tx, f.session, { serialId: b.serialId, imei: number, status: "in_stock" });
      expect(rets).toHaveLength(1);
      expect(rets[0]).toMatchObject({ id: r.returnId, kind: "buyer", total: "11500.00", refunded: "11500.00", fee: "500.00", condition: "damaged", reversed: false, canReverse: true, parentId: inv.id });
      expect(rets[0]!.by).toBeTruthy();
      // not for someone without the cancel key
      expect((await deviceReturns(tx, f.without("sale.return.delete"), { serialId: b.serialId, imei: number, status: "in_stock" }))[0]!.canReverse).toBe(false);
      await expect(tx.transaction((sp) => reverseUsedReturnTx(sp, f.without("sale.return.delete"), reverseReturnSchema.parse({ serialId: b.serialId, returnId: r.returnId })))).rejects.toThrow(/sale\.return\.delete/);

      const rev = await reverseUsedReturnTx(tx, f.session, reverseReturnSchema.parse({ serialId: b.serialId, returnId: r.returnId, reason: "Wrong phone" }));
      expect(rev).toMatchObject({ kind: "buyer", status: "sold" });
      const d = (await getDevice(tx, f.session, b.serialId))!;
      expect(d.status).toBe("sold"); expect(d.listed).toBe(false);
      expect(d.sale).toMatchObject({ docId: inv.id });
      // each phone keeps its own batch: ours is out, the other one untouched
      const batches = await tx.execute<{ id: number; status: string; rem: string }>(sql`select ps.id::int as id, ps.status, l.qty_remaining::text as rem from product_serials ps join stock_layers l on l.id = ps.layer_id where ps.id in (${b.serialId}, ${other.serialId}) order by ps.id`);
      expect(batches.map((x) => [Number(x.id), x.status, Number(x.rem)])).toEqual([[other.serialId, "in_stock", 1], [b.serialId, "sold", 0]]);
      const [cn] = await tx.execute<{ status: string }>(sql`select status from documents where id = ${r.returnId}`);
      expect(cn!.status).toBe("cancelled");
      // the refund is handed back by a reversal (the original refund row stays, as it was paid)
      const [refund] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from payments p where p.is_refund and p.deleted_at is null and p.contact_id = ${cust}
        and not exists (select 1 from payments r where r.refund_of_payment_id = p.id and r.deleted_at is null and r.amount = p.amount)`);
      expect(refund!.n).toBe(0);
      const [bill] = await tx.execute<{ paid_total: string; grand_total: string }>(sql`select paid_total::text, grand_total::text from documents where id = ${inv.id}`);
      expect(Number(bill!.paid_total)).toBe(12000);
      rets = await deviceReturns(tx, f.session, { serialId: b.serialId, imei: number, status: "sold" });
      expect(rets[0]).toMatchObject({ reversed: true, canReverse: false });
      await expect(tx.transaction((sp) => reverseUsedReturnTx(sp, f.session, reverseReturnSchema.parse({ serialId: b.serialId, returnId: r.returnId })))).rejects.toThrow(/already reversed/);
      expect(await stockDrift(tx, f.bid)).toEqual([]);

      // 2) to the wallet, then reversed: the top-up is taken back
      const w = await buyerReturnTx(tx, f.session, buyerReturnSchema.parse({ serialId: b.serialId, refundTo: "wallet", paymentMethodId: f.cash, relist: false }));
      expect(w.toWallet).toBe("12000.00");
      const wallet = async () => Number((await tx.execute<{ n: string }>(sql`select coalesce(sum(amount), 0)::text as n from payments where contact_id = ${cust} and direction = 'in' and not is_refund and deleted_at is null and note like 'Wallet top-up%'`))[0]!.n);
      expect(await wallet()).toBe(12000);
      const rev2 = await reverseUsedReturnTx(tx, f.session, reverseReturnSchema.parse({ serialId: b.serialId, returnId: w.returnId }));
      expect(rev2.walletBack).toBe("12000.00");
      expect(await wallet()).toBe(0);
      expect((await getDevice(tx, f.session, b.serialId))!.status).toBe("sold");

      // 3) once the phone is sold again, an old return can't be reversed
      const w2 = await buyerReturnTx(tx, f.session, buyerReturnSchema.parse({ serialId: b.serialId, refundTo: "credit", relist: true }));
      await f.sell(b.serialId, 11000, 11000);
      await expect(tx.transaction((sp) => reverseUsedReturnTx(sp, f.session, reverseReturnSchema.parse({ serialId: b.serialId, returnId: w2.returnId })))).rejects.toThrow(/sold again/);
    });
  });

  it("return to seller: the restocking fee the seller keeps, the condition, and reversing it", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const b = await buyDeviceTx(tx, f.session, f.buy({ pay: { amount: 6000, paymentMethodId: f.cash, accountId: null } }));
      const ret = (over: Record<string, unknown>) => returnSchema.parse({ serialId: b.serialId, reason: "Seller wants it back", paymentMethodId: f.cash, ...over });
      // the fee comes out of what the seller was paid
      await expect(tx.transaction((sp) => returnToSellerTx(sp, f.session, ret({ restockingFee: 6500 })))).rejects.toThrow(/fee they keep can't be more/);
      await expect(tx.transaction((sp) => returnToSellerTx(sp, f.session, ret({ restockingFee: 500, refundAmount: 5800 })))).rejects.toThrow(/can't refund more than 5500\.00/);

      const r = await returnToSellerTx(tx, f.session, ret({ restockingFee: 500, refundAmount: 5000, rest: "owed", condition: "damaged" }));
      expect(r).toMatchObject({ refunded: "5000.00", fee: "500.00", writtenOff: "0.00", sellerOwes: "500.00" });
      const [dn] = await tx.execute<{ grand_total: string; paid_total: string; meta: { restockingFee: string; usedReturn: { condition: string; to: string } }; notes: string }>(sql`select grand_total::text, paid_total::text, meta, notes from documents where id = ${r.returnId}`);
      expect(Number(dn!.grand_total)).toBe(9500); // 10,000 less the fee
      expect(dn!.meta.restockingFee).toBe("500.00");
      expect(dn!.meta.usedReturn).toMatchObject({ condition: "damaged", to: "seller" });
      expect(dn!.notes).toMatch(/Condition: Damaged/);
      let d = (await getDevice(tx, f.session, b.serialId))!;
      expect(d.status).toBe("returned");

      const rets = await deviceReturns(tx, f.session, { serialId: b.serialId, imei: d.imei, status: d.status });
      expect(rets[0]).toMatchObject({ kind: "seller", total: "9500.00", refunded: "5000.00", fee: "500.00", condition: "damaged", reversed: false, canReverse: true });
      // seller money is hidden without view_buy_price
      expect((await deviceReturns(tx, f.without("used_devices.view_buy_price"), { serialId: b.serialId, imei: d.imei, status: d.status }))[0]).toMatchObject({ total: null, refunded: null, fee: null, condition: "damaged" });

      // reversed: back in stock (not listed), the refund voided, the buy owed again as before
      await expect(tx.transaction((sp) => reverseUsedReturnTx(sp, f.without("purchase.return.delete"), reverseReturnSchema.parse({ serialId: b.serialId, returnId: r.returnId })))).rejects.toThrow(/purchase\.return\.delete/);
      const rev = await reverseUsedReturnTx(tx, f.session, reverseReturnSchema.parse({ serialId: b.serialId, returnId: r.returnId }));
      expect(rev).toMatchObject({ kind: "seller", status: "in_stock" });
      d = (await getDevice(tx, f.session, b.serialId))!;
      expect(d).toMatchObject({ status: "in_stock", listed: false });
      expect(Number(d.paidTotal)).toBe(6000);
      expect(d.sellerReturn).toBeNull();
      expect(await stockDrift(tx, f.bid)).toEqual([]);

      // fee + write-off together: nothing left owed by the seller
      const r2 = await returnToSellerTx(tx, f.session, ret({ restockingFee: 1000, refundAmount: 2000, rest: "write_off" }));
      expect(r2).toMatchObject({ refunded: "2000.00", fee: "1000.00", writtenOff: "3000.00", sellerOwes: "0.00" });
      const [dn2] = await tx.execute<{ grand_total: string }>(sql`select grand_total::text from documents where id = ${r2.returnId}`);
      expect(Number(dn2!.grand_total)).toBe(6000); // 10,000 − 1,000 fee − 3,000 let go
    });
  });

  it("ID verified is kept on the seller's contact, with who and when", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const b = await buyDeviceTx(tx, f.session, f.buy());
      let d = (await getDevice(tx, f.session, b.serialId))!;
      expect(d.seller).toMatchObject({ idVerifiedAt: null, idVerifiedBy: null });
      // the buy also put the ID on the contact (rentals read it there)
      const [c] = await tx.execute<{ id_type: string; id_number: string }>(sql`select id_type, id_number from contacts where id = ${d.seller!.contactId}`);
      expect(c).toMatchObject({ id_type: "aadhaar", id_number: "1234 5678 9012" });

      await setSellerIdVerifiedTx(tx, f.session, b.serialId, true);
      d = (await getDevice(tx, f.session, b.serialId))!;
      expect(d.seller!.idVerifiedAt).toBeTruthy();
      expect(d.seller!.idVerifiedBy).toBeTruthy();
      // the same seller's next phone is already verified
      const b2 = await buyDeviceTx(tx, f.session, f.buy({ seller: { contactId: d.seller!.contactId, name: "", mobile: "" } }));
      expect((await getDevice(tx, f.session, b2.serialId))!.seller!.idVerifiedAt).toBeTruthy();
      await setSellerIdVerifiedTx(tx, f.session, b.serialId, false);
      expect((await getDevice(tx, f.session, b2.serialId))!.seller!.idVerifiedAt).toBeNull();

      // ticked on the buy screen
      const b3 = await buyDeviceTx(tx, f.session, f.buy({ idVerified: true }));
      expect((await getDevice(tx, f.session, b3.serialId))!.seller!.idVerifiedAt).toBeTruthy();
    });
  });

  it("phones report: paid to sellers, collected from buyers, status and search; the dues view", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await buyDeviceTx(tx, f.session, f.buy({ price: 10000, pay: { amount: 4000, paymentMethodId: f.cash, accountId: null } }));
      const b = await buyDeviceTx(tx, f.session, f.buy({ price: 8000 }));
      const c = await buyDeviceTx(tx, f.session, f.buy({ price: 5000, pay: null, seller: { name: "Other Seller", mobile: "97" + Math.floor(1e7 + Math.random() * 9e7) } }));
      const cust = await f.customer("Dues Buyer");
      const inv = await f.sell(a.serialId, 12000, 3000, cust);
      await f.sell(b.serialId, 9000, 9000);

      const r = await phonesReport(tx, f.session, { from: f.today, to: f.today, q: f.brand });
      expect(r.totals).toMatchObject({ count: 3, bought: "23000.00", paidToSellers: "12000.00", sellerDue: "11000.00", soldCount: 2, sales: "21000.00", collectedFromBuyers: "12000.00", buyerDue: "9000.00" });
      const ra = r.rows.find((x) => x.serialId === a.serialId)!;
      expect(ra).toMatchObject({ buyPrice: "10000.00", paidToSeller: "4000.00", sellerDue: "6000.00", soldFor: "12000.00", collected: "3000.00", buyerDue: "9000.00", buyerName: "Dues Buyer", sellerName: "Ravi Seller", saleDocId: inv.id });
      // status and search
      expect((await phonesReport(tx, f.session, { from: f.today, to: f.today, q: f.brand, status: "sold" })).totals.count).toBe(2);
      expect((await phonesReport(tx, f.session, { from: f.today, to: f.today, q: f.brand, status: "in_stock" })).rows.map((x) => x.serialId)).toEqual([c.serialId]);
      expect((await phonesReport(tx, f.session, { from: f.today, to: f.today, q: "Other Seller" })).rows.map((x) => x.serialId)).toEqual([c.serialId]);
      expect((await phonesReport(tx, f.session, { from: f.today, to: f.today, q: "Dues Buyer" })).rows.map((x) => x.serialId)).toEqual([a.serialId]);
      // all time finds them too; another period does not
      expect((await phonesReport(tx, f.session, { from: null, to: null, q: f.brand })).totals.count).toBe(3);
      // past the cap the list is cut but the totals are still every phone
      const whole = await phonesReport(tx, f.session, { from: null, to: null, q: f.brand });
      const cut = await phonesReport(tx, f.session, { from: null, to: null, q: f.brand, cap: 1 });
      expect([cut.rows.length, cut.truncated, whole.truncated, cut.total]).toEqual([1, true, false, whole.rows.length]);
      expect(cut.totals).toEqual(whole.totals);
      expect((await phonesReport(tx, f.session, { from: "2001-01-01", to: "2001-01-31", q: f.brand })).totals.count).toBe(0);
      // no buy figures without view_buy_price; no seller without view_seller (and no searching by them)
      const np = await phonesReport(tx, f.without("used_devices.view_buy_price"), { from: f.today, to: f.today, q: f.brand });
      expect(np.totals).toMatchObject({ bought: null, paidToSellers: null, sellerDue: null, collectedFromBuyers: "12000.00" });
      expect(np.rows[0]).toMatchObject({ buyPrice: null, paidToSeller: null });
      const ns = await phonesReport(tx, f.without("used_devices.view_seller"), { from: f.today, to: f.today, q: f.brand });
      expect(ns.rows.every((x) => x.sellerName === null)).toBe(true);
      expect((await phonesReport(tx, f.without("used_devices.view_seller"), { from: f.today, to: f.today, q: "Other Seller" })).rows).toHaveLength(0);

      // dues: what we owe sellers (a + c) and what buyers owe (a's bill)
      const dues = await usedDues(tx, f.session, f.brand.slice(0, 0));
      const mine = (ids: number[]) => (x: { serialId: number | null }) => ids.includes(x.serialId ?? 0);
      const s = dues.sellers.filter(mine([a.serialId, b.serialId, c.serialId]));
      expect(s.map((x) => [x.serialId, x.due]).sort()).toEqual([[a.serialId, "6000.00"], [c.serialId, "5000.00"]].sort());
      const bu = dues.buyers.filter((x) => x.docId === inv.id);
      expect(bu).toHaveLength(1);
      expect(bu[0]).toMatchObject({ kind: "buyer", name: "Dues Buyer", total: "12000.00", paid: "3000.00", due: "9000.00" });
      expect((await usedDues(tx, f.session, "Dues Buyer")).buyers.map((x) => x.docId)).toEqual([inv.id]);
      expect((await usedDues(tx, f.session, "Dues Buyer")).sellers).toHaveLength(0);
      const noMoney = await usedDues(tx, f.without("used_devices.view_buy_price"));
      expect(noMoney.sellers).toHaveLength(0); expect(noMoney.totals.sellerDue).toBeNull();
      // paying the seller clears the due
      await paySellerTx(tx, f.session, paySellerSchema.parse({ serialId: c.serialId, amount: 5000, paymentMethodId: f.cash }));
      expect((await usedDues(tx, f.session, "Other Seller")).sellers).toHaveLength(0);

      // the same figures as a table for CSV / print
      const table = await usedReportTable(tx, f.session, "phones", { from: f.today, to: f.today, q: f.brand, status: null });
      expect(table.rows).toHaveLength(3);
      expect(table.totals).toMatchObject({ paidToSeller: "17000.00", collected: "12000.00" });
      const csv = toCsv(table.columns, table.rows, table.totals, "Asia/Kolkata");
      expect(csv.split("\n")[0]).toContain("Paid to seller");
      expect(csv.split("\n")).toHaveLength(5); // header + 3 phones + totals
      const duesTable = await usedReportTable(tx, f.session, "dues", { from: null, to: null, q: "Dues Buyer", status: null });
      expect(duesTable.rows).toHaveLength(1);
      expect(duesTable.rows[0]).toMatchObject({ side: "Buyer owes us", due: "9000.00" });
      for (const v of ["stock", "profit", "period", "brand", "margin"] as const) expect((await usedReportTable(tx, f.session, v, { from: f.today, to: f.today, q: "", status: null })).columns.length).toBeGreaterThan(3);
    });
  });
});

describe("used phone share messages", () => {
  it("has editable texts for bought-from-seller and sold-to-buyer", () => {
    const t = shareTemplatesOf({ shareTemplates: { usedSold: "Hi {customer}, {device} ({imei}) — {link}" } });
    expect(t.usedBought).toBe(SHARE_DEFAULTS.usedBought);
    expect(fillTemplate(t.usedSold, { customer: "Meera", device: "Apple iPhone 13", imei: "356789012345678", link: "https://x/i/abc" })).toBe("Hi Meera, Apple iPhone 13 (356789012345678) — https://x/i/abc");
    const bought = fillTemplate(SHARE_DEFAULTS.usedBought, { customer: "Ravi", docNo: "UD-26-0004", device: "Apple iPhone 13 128GB", imei: "356789012345678", amount: "₹10,000.00", paid: "₹4,000.00", due: "₹6,000.00", dueAmount: 6000, link: "https://x/i/abc", shop: "My Shop" });
    expect(bought).toContain("UD-26-0004"); expect(bought).toContain("356789012345678"); expect(bought).toContain("₹6,000.00"); expect(bought).toContain("https://x/i/abc");
    expect(fillTemplate(SHARE_DEFAULTS.usedBought, { customer: "Ravi", docNo: "UD-1", device: "X", imei: "1", amount: "₹1", paid: "₹1", due: "₹0", dueAmount: 0, link: "L", shop: "S" })).not.toContain("balance due");
  });
});
