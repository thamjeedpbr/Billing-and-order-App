import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { issueStock, stockDrift, type Tx } from "../src/lib/services/stock";
import {
  addRefurbishCostTx, buyDeviceTx, buySchema, cancelBuyTx, checkImeiTx, editBuyPriceTx, getDevice, listDevices, returnToSellerTx, returnSchema, refurbishSchema, setListedTx, tabCounts, buyRegister,
  paySellerTx, priceHint, usedInvoiceInfo,
} from "../src/lib/services/used-devices";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { marginBreakup } from "../src/lib/services/tax";
import { UNTAXED } from "../src/lib/services/reports/tax";
import { boughtSold, byBrand, marginSchemeSales, profitPerDevice, usedDevicesWidgetData, usedStock } from "../src/lib/services/used-devices-reports";
import { conditionScore, DEFAULT_SETTINGS, suggestGrade } from "../src/lib/services/used-devices-config";
import { glSql } from "../src/lib/services/gl";
import { renderBill } from "../src/lib/services/print";
import { saleReceiptText } from "../src/lib/services/sale-receipt";

/**
 * Used devices (modules/used-devices.md, docs/25 M2): the one-transaction buy, IMEI rules, refurbish cost, return to
 * the seller, cancel and price edits. Each test runs in a rolled-back transaction against TEST_DATABASE_URL.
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

/** A random 15-digit IMEI with a correct Luhn check digit. */
function imei(): string {
  const body = "35" + Array.from({ length: 12 }, () => Math.floor(Math.random() * 10)).join("");
  let sum = 0;
  for (let i = 0; i < 14; i++) { let d = Number(body[13 - i]); if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } sum += d; }
  return body + String((10 - (sum % 10)) % 10);
}

async function fixture(tx: Tx, o: { idRequired?: boolean } = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
  const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
  const session = {
    user: { ...userRow, maxSalesDiscountPercent: null },
    business: { ...business, transactionEditDays: 30, enabledModules: { ...(business.enabledModules ?? {}), used_devices: true }, settings: { ...(business.settings ?? {}), used_devices: { ...DEFAULT_SETTINGS, idRequired: o.idRequired ?? false } }, supplierBillRequired: false },
    permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)],
  } as unknown as Session;
  const L = Number(loc!.id);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)
  const buy = (over: Record<string, unknown> = {}) => buySchema.parse({
    locationId: L, docDate: today, imei: imei(), brand: "TestBrand" + Math.floor(Math.random() * 1e6), model: "X 12", storage: "128GB", colour: "Black", batteryHealth: 88,
    included: ["box"], condition: { screen_scratches: true }, seller: { name: "Ravi Seller", mobile: "98" + Math.floor(1e7 + Math.random() * 9e7) },
    idProofType: "Aadhaar", idProofNumber: "1234 5678 9012", declaration: true, price: 10000,
    pay: { amount: 4000, paymentMethodId: Number(cash!.id), accountId: null }, listed: true, marginScheme: true, ...over,
  });
  return { session, L, bid: Number(business.id), today, buy, cash: Number(cash!.id), userId: Number(user.id) };
}

const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute<T & Record<string, unknown>>(q))[0]!;

run("used devices", () => {
  it("grade suggestion follows the condition score", () => {
    expect(conditionScore(DEFAULT_SETTINGS.questions, {})).toBe(100);
    expect(suggestGrade(DEFAULT_SETTINGS.grades, 100)).toBe("A");
    expect(suggestGrade(DEFAULT_SETTINGS.grades, conditionScore(DEFAULT_SETTINGS.questions, { screen_cracked: true }))).toBe("B");
    expect(suggestGrade(DEFAULT_SETTINGS.grades, conditionScore(DEFAULT_SETTINGS.questions, { screen_cracked: true, account_locked: true }))).toBe("D");
  });

  it("buy = a received used_buy purchase, a serial at the price paid, the details row and the payment", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const input = f.buy();
      const r = await buyDeviceTx(tx, f.session, input);
      expect(r.warning).toBeNull();
      expect(r.docNo).toMatch(/^UD-\d{2}-/);
      const doc = await one<{ type: string; sub_type: string; status: string; grand_total: string; paid_total: string; payment_status: string; contact_id: number }>(tx, sql`select type, sub_type, status, grand_total, paid_total, payment_status, contact_id from documents where id = ${r.purchaseId}`);
      expect(doc).toMatchObject({ type: "purchase", sub_type: "used_buy", status: "received", payment_status: "partial" });
      expect(Number(doc.grand_total)).toBe(10000);
      expect(Number(doc.paid_total)).toBe(4000);
      const alloc = await one<{ n: string }>(tx, sql`select coalesce(sum(amount), 0) as n from payment_allocations where document_id = ${r.purchaseId}`);
      expect(Number(alloc.n)).toBe(4000);
      const ser = await one<{ status: string; unit_cost: string; margin_scheme: boolean; layer_cost: string; qty: string; is_used: boolean; serials_on: boolean }>(tx, sql`
        select ps.status, ps.unit_cost, ps.margin_scheme, l.unit_cost as layer_cost, l.qty_remaining as qty, p.is_used, p.enable_serial_numbers as serials_on
          from product_serials ps join stock_layers l on l.id = ps.layer_id join products p on p.id = ps.product_id where ps.id = ${r.serialId}`);
      expect(ser).toMatchObject({ status: "in_stock", margin_scheme: true, is_used: true, serials_on: true });
      expect(Number(ser.unit_cost)).toBe(10000); expect(Number(ser.layer_cost)).toBe(10000); expect(Number(ser.qty)).toBe(1);
      const det = await one<{ buy_price: string; asking_price: string; min_price: string; grade: string; condition_score: number; seller_contact_id: number }>(tx, sql`select * from used_device_details where serial_id = ${r.serialId}`);
      expect(Number(det.buy_price)).toBe(10000);
      expect(Number(det.asking_price)).toBe(12000); // paid × 1.20
      expect(Number(det.min_price)).toBe(10500);
      expect(det.grade).toBe("A"); // 100 − 6 (scratches) = 94
      expect(Number(det.seller_contact_id)).toBe(Number(doc.contact_id));
      const seller = await one<{ kind: string }>(tx, sql`select kind from contacts where id = ${doc.contact_id}`);
      expect(seller.kind).toBe("supplier");
      expect(await stockDrift(tx, f.bid)).toEqual([]);

      // a second phone of the same brand reuses the generic product
      const r2 = await buyDeviceTx(tx, f.session, f.buy({ brand: input.brand, pay: null }));
      const prods = await one<{ n: number }>(tx, sql`select count(distinct product_id)::int as n from product_serials where id in (${r.serialId}, ${r2.serialId})`);
      expect(prods.n).toBe(1);

      // list, tabs, device page, register
      const counts = await tabCounts(tx, f.session);
      expect(counts.in_stock).toBeGreaterThanOrEqual(2);
      const list = await listDevices(tx, f.session, { tab: "in_stock", q: input.imei });
      expect(list.rows.map((x) => x.serialId)).toEqual([r.serialId]);
      expect(list.rows[0]!.cost).not.toBeNull();
      const dev = await getDevice(tx, f.session, r.serialId);
      expect(dev?.money?.expectedProfit).toBe("2000.00");
      expect(dev?.seller?.idProofNumber).toBe("1234 5678 9012");
      const reg = await buyRegister(tx, f.session, f.today, f.today);
      expect(reg.find((x) => x.purchaseId === r.purchaseId)).toMatchObject({ imei: input.imei, idProofType: "Aadhaar", sellerName: "Ravi Seller" });
    });
  });

  it("a customer picked as the seller becomes 'both'", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${f.bid}, 'customer', 'T-Cust', '9000011111') returning id`);
      await buyDeviceTx(tx, f.session, f.buy({ seller: { contactId: Number(c!.id) } }));
      expect((await one<{ kind: string }>(tx, sql`select kind from contacts where id = ${c!.id}`)).kind).toBe("both");
    });
  });

  it("a failing step saves nothing", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const input = f.buy({ pay: { amount: 500, paymentMethodId: 987654321, accountId: null } }); // unknown method: fails after the receipt
      const before = await one<{ d: number; c: number }>(tx, sql`select (select count(*)::int from documents where business_id = ${f.bid}) as d, (select count(*)::int from contacts where business_id = ${f.bid}) as c`);
      await expect(tx.transaction((sp) => buyDeviceTx(sp, f.session, input))).rejects.toThrow(/payment method/i);
      const after = await one<{ d: number; c: number }>(tx, sql`select (select count(*)::int from documents where business_id = ${f.bid}) as d, (select count(*)::int from contacts where business_id = ${f.bid}) as c`);
      expect(after).toEqual(before);
      expect((await tx.execute(sql`select 1 from product_serials where serial_number = ${input.imei}`)).length).toBe(0);
    });
  });

  it("IMEI rules: Luhn for phones, in stock refused, sold before allowed with a warning", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const good = imei();
      const bad = good.slice(0, 14) + String((Number(good[14]) + 1) % 10);
      await expect(buyDeviceTx(tx, f.session, f.buy({ imei: bad }))).rejects.toThrow(/valid IMEI/);
      expect((await checkImeiTx(tx, f.bid, bad)).valid).toBe(false);
      // "Not a phone": any serial
      const lap = await buyDeviceTx(tx, f.session, f.buy({ imei: "LAP-" + Math.floor(Math.random() * 1e9), notAPhone: true, pay: null }));
      expect(lap.serialId).toBeGreaterThan(0);

      const first = await buyDeviceTx(tx, f.session, f.buy({ imei: good }));
      expect((await checkImeiTx(tx, f.bid, good)).blocked).toMatch(/already in stock/);
      await expect(buyDeviceTx(tx, f.session, f.buy({ imei: good }))).rejects.toThrow(/already in stock/);

      // sell it (a bare sale document through the stock engine), then buy it back
      const ps = await one<{ product_id: number; variation_id: number }>(tx, sql`select product_id, variation_id from product_serials where id = ${first.serialId}`);
      const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by, doc_no) values (${"t" + Math.random()}, ${f.bid}, ${f.L}, 'sale', 'final', now(), ${f.userId}, 'T-INV-1') returning id`);
      const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_exc, unit_price_inc) values (${d!.id}, 1, ${ps.product_id}, ${ps.variation_id}, 1, 12500, 12500) returning id`);
      await issueStock(tx, { businessId: f.bid, locationId: f.L, variationId: Number(ps.variation_id), productId: Number(ps.product_id), documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: f.userId, type: "sale", qty: 1, serials: [good] });
      const sold = await getDevice(tx, f.session, first.serialId);
      expect(sold?.status).toBe("sold");
      expect(sold?.money?.profit).toBe("2500.00");
      expect((await checkImeiTx(tx, f.bid, good)).soldBefore?.docNo).toBe("T-INV-1");
      // the price paid can't be edited after the sale
      await expect(editBuyPriceTx(tx, f.session, { serialId: first.serialId, price: 9000 })).rejects.toThrow(/sold/);

      const again = await buyDeviceTx(tx, f.session, f.buy({ imei: good, price: 7000, pay: null }));
      expect(again.warning).toMatch(/We sold this phone before.*T-INV-1/);
      expect(again.serialId).toBe(first.serialId); // same unit, details replaced
      expect(Number((await one<{ buy_price: string }>(tx, sql`select buy_price from used_device_details where serial_id = ${again.serialId}`)).buy_price)).toBe(7000);
      expect(await stockDrift(tx, f.bid)).toEqual([]);
    });
  });

  it("ID proof and declaration are required", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { idRequired: true });
      await expect(buyDeviceTx(tx, f.session, f.buy({ idProofNumber: "" }))).rejects.toThrow(/ID proof/);
      await expect(buyDeviceTx(tx, f.session, f.buy({ declaration: false }))).rejects.toThrow(/declaration/);
    });
  });

  it("refurbish cost raises the serial and layer cost; cancel is then blocked; return to seller works", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await buyDeviceTx(tx, f.session, f.buy({ pay: { amount: 10000, paymentMethodId: f.cash, accountId: null } }));
      await addRefurbishCostTx(tx, f.session, refurbishSchema.parse({ serialId: r.serialId, amount: 1500, note: "New battery" }));
      const c = await one<{ unit_cost: string; layer_cost: string; refurbish_cost: string }>(tx, sql`
        select ps.unit_cost, l.unit_cost as layer_cost, u.refurbish_cost from product_serials ps join stock_layers l on l.id = ps.layer_id join used_device_details u on u.serial_id = ps.id where ps.id = ${r.serialId}`);
      expect(Number(c.unit_cost)).toBe(11500); expect(Number(c.layer_cost)).toBe(11500); expect(Number(c.refurbish_cost)).toBe(1500);
      await expect(cancelBuyTx(tx, f.session, r.serialId, null)).rejects.toThrow(/Refurbish cost/);

      await setListedTx(tx, f.session, r.serialId, false);
      expect((await listDevices(tx, f.session, { tab: "not_listed" })).rows.some((x) => x.serialId === r.serialId)).toBe(true);

      const ret = await returnToSellerTx(tx, f.session, returnSchema.parse({ serialId: r.serialId, reason: "Seller wants it back", refundAmount: 10000, paymentMethodId: f.cash }));
      expect(ret.docNo).toBeTruthy();
      expect((await one<{ status: string }>(tx, sql`select status from product_serials where id = ${r.serialId}`)).status).toBe("returned");
      const rd = await one<{ type: string; parent_id: number; grand_total: string }>(tx, sql`select type, parent_id, grand_total from documents where id = ${ret.returnId}`);
      expect(rd).toMatchObject({ type: "purchase_return" });
      expect(Number(rd.parent_id)).toBe(r.purchaseId);
      expect(Number(rd.grand_total)).toBe(10000);
      expect(await stockDrift(tx, f.bid)).toEqual([]);
    });
  });

  it("cancel buy reverses stock and voids the payment; edit price moves the layer cost", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await buyDeviceTx(tx, f.session, f.buy());
      await editBuyPriceTx(tx, f.session, { serialId: a.serialId, price: 9000 });
      const e = await one<{ unit_cost: string; layer_cost: string; grand_total: string; buy_price: string }>(tx, sql`
        select ps.unit_cost, l.unit_cost as layer_cost, d.grand_total, u.buy_price from product_serials ps join stock_layers l on l.id = ps.layer_id join used_device_details u on u.serial_id = ps.id join documents d on d.id = u.purchase_document_id where ps.id = ${a.serialId}`);
      expect([Number(e.unit_cost), Number(e.layer_cost), Number(e.grand_total), Number(e.buy_price)]).toEqual([9000, 9000, 9000, 9000]);
      await expect(editBuyPriceTx(tx, f.session, { serialId: a.serialId, price: 3000 })).rejects.toThrow(/already paid/);

      const c = await cancelBuyTx(tx, f.session, a.serialId, "Wrong entry");
      expect(c.paymentVoided).toBe("4000.00");
      const st = await one<{ status: string; doc_status: string; paid: string }>(tx, sql`select ps.status, d.status as doc_status, d.paid_total as paid from product_serials ps join used_device_details u on u.serial_id = ps.id join documents d on d.id = u.purchase_document_id where ps.id = ${a.serialId}`);
      expect(st).toMatchObject({ status: "void", doc_status: "cancelled" });
      expect(Number(st.paid)).toBe(0);
      expect(await stockDrift(tx, f.bid)).toEqual([]);
    });
  });

  it("tenant isolation: another business can't see or touch the phone, nor use our contacts", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await buyDeviceTx(tx, f.session, f.buy());
      const [b2] = await tx.execute<{ id: number }>(sql`insert into businesses (name) values ('T-Other shop') returning id`);
      const [l2] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name) values (${b2!.id}, 'O1', 'Other') returning id`);
      const other = { ...f.session, business: { ...f.session.business!, id: Number(b2!.id) }, locationIds: [Number(l2!.id)] } as Session;
      expect(await getDevice(tx, other, r.serialId)).toBeNull();
      expect((await listDevices(tx, other, { tab: "in_stock" })).total).toBe(0);
      await expect(addRefurbishCostTx(tx, other, refurbishSchema.parse({ serialId: r.serialId, amount: 10, note: "x" }))).rejects.toThrow(/not found/);
      await expect(returnToSellerTx(tx, other, returnSchema.parse({ serialId: r.serialId }))).rejects.toThrow(/not found/);
      const seller = await one<{ contact_id: number }>(tx, sql`select contact_id from documents where id = ${r.purchaseId}`);
      await expect(buyDeviceTx(tx, other, f.buy({ locationId: Number(l2!.id), seller: { contactId: Number(seller.contact_id) }, pay: null }))).rejects.toThrow(/Seller not found/);
      // the same IMEI is a different unit in another business
      expect((await checkImeiTx(tx, Number(b2!.id), (await one<{ serial_number: string }>(tx, sql`select serial_number from product_serials where id = ${r.serialId}`)).serial_number)).blocked).toBeNull();
    });
  });
  // ───────────────────────────── margin scheme, money flows, reports ─────────────────────────────
  it("marginBreakup: tax on the margin only, nothing below the buy price", () => {
    const gst = [{ component: "CGST", rate: 9 }, { component: "SGST", rate: 9 }];
    const ex = marginBreakup(12000, 10000, "exclusive", gst);
    expect(ex.taxable).toBe("2000"); expect(Number(ex.taxTotal)).toBe(360); expect(Number(ex.priceInc)).toBe(12360); expect(Number(ex.taxableExc)).toBe(12000);
    const inc = marginBreakup(11800, 10000, "inclusive", gst);
    expect(Number(inc.taxable)).toBeCloseTo(1525.4237, 3); expect(Number(inc.taxTotal)).toBeCloseTo(274.5763, 3); expect(Number(inc.priceInc)).toBe(11800);
    const below = marginBreakup(9000, 10000, "inclusive", gst);
    expect(Number(below.taxTotal)).toBe(0); expect(Number(below.taxable)).toBe(0); expect(Number(below.priceInc)).toBe(9000);
  });

  async function taxed(tx: Tx, f: Awaited<ReturnType<typeof fixture>>, serialId: number) {
    // an 18% category (CGST 9 + SGST 9) on the phone's used product
    const [cat] = await tx.execute<{ id: number }>(sql`insert into tax_categories (business_id, name, nominal_rate) values (${f.bid}, ${"T-GST18-" + Math.random()}, 18) returning id`);
    await tx.execute(sql`insert into tax_rules (business_id, tax_category_id, components) values (${f.bid}, ${cat!.id}, ${JSON.stringify([{ component: "CGST", rate: 9 }, { component: "SGST", rate: 9 }])}::jsonb)`);
    const ps = await one<{ product_id: number; variation_id: number; serial_number: string }>(tx, sql`select product_id, variation_id, serial_number from product_serials where id = ${serialId}`);
    await tx.execute(sql`update products set tax_category_id = ${cat!.id} where id = ${ps.product_id}`);
    return { V: Number(ps.variation_id), imei: ps.serial_number, cat: Number(cat!.id) };
  }
  // the screens send the item's own tax category (assertPricing enforces it for users without edit-price)
  const sell = (f: Awaited<ReturnType<typeof fixture>>, V: number, imei: string, price: number, mode: "inclusive" | "exclusive" = "inclusive", pay = price, taxCategoryId: number | null = null) => saleSchema.parse({
    id: null, status: "final", subType: "invoice", contactId: null, locationId: f.L, docDate: null,
    lines: [{ variationId: V, quantity: 1, unitPrice: price, priceMode: mode, serials: [imei], taxCategoryId }], payments: [{ paymentMethodId: f.cash, accountId: null, amount: pay }],
  });

  it("margin scheme: the sale is taxed on price − price paid; a return reverses the same tax; others are taxed in full", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await buyDeviceTx(tx, f.session, f.buy({ price: 10000, pay: null }));
      const t = await taxed(tx, f, a.serialId);
      await addRefurbishCostTx(tx, f.session, refurbishSchema.parse({ serialId: a.serialId, amount: 500, note: "Glass" })); // not in the margin base

      // exclusive 12,000 against a 10,000 buy → taxable 2,000, tax 360
      const inv = await saveSaleTx(tx, f.session, sell(f, t.V, t.imei, 12000, "exclusive", 12360, t.cat));
      const l = await one<{ id: number; unit_price_exc: string; unit_tax: string; unit_price_inc: string; line_total: string; tax_breakup: Array<{ amount: string }> }>(tx, sql`select id, unit_price_exc, unit_tax, unit_price_inc, line_total, tax_breakup from document_lines where document_id = ${inv.id}`);
      expect([Number(l.unit_price_exc), Number(l.unit_tax), Number(l.unit_price_inc), Number(l.line_total)]).toEqual([12000, 360, 12360, 12360]);
      expect(l.tax_breakup.reduce((x, c) => x + Number(c.amount), 0)).toBeCloseTo(360, 4);
      const ml = await one<{ buy_price: string; margin: string; taxable: string; tax: string }>(tx, sql`select * from used_margin_lines where document_line_id = ${l.id}`);
      expect([Number(ml.buy_price), Number(ml.margin), Number(ml.taxable), Number(ml.tax)]).toEqual([10000, 2000, 2000, 360]);
      const d = await one<{ tax_amount: string; grand_total: string }>(tx, sql`select tax_amount, grand_total from documents where id = ${inv.id}`);
      expect([Number(d.tax_amount), Number(d.grand_total)]).toEqual([360, 12360]);
      // profit uses the full cost (paid + refurbish) and the price without tax
      const dev = await getDevice(tx, f.session, a.serialId);
      expect(dev?.money?.profit).toBe("1500.00"); // 12,000 − 10,500
      expect(dev?.money?.marginSale).toMatchObject({ taxable: "2000.0000", tax: "360.0000" });

      // the invoice hides the margin tax: no other tax lines to print, the line is flagged
      const info = await usedInvoiceInfo(tx, f.bid, inv.id);
      expect(info?.hasMargin).toBe(true); expect(info?.otherTax).toEqual([]); expect(info?.lines[Number(l.id)]).toMatchObject({ margin: true, imei: t.imei });

      // the GST reports' taxable value for this line is the margin, not the price
      const gst = await one<{ taxable: string }>(tx, sql`select dl.quantity * (dl.unit_price_exc - ${UNTAXED}) as taxable from document_lines dl where dl.id = ${l.id}`);
      expect(Number(gst.taxable)).toBe(2000);

      // the margin-scheme report and the widget
      const ms = await marginSchemeSales(tx, f.session, f.today, f.today);
      const row = ms.rows.find((r) => r.docId === inv.id)!;
      expect(row).toMatchObject({ saleValue: "12000.00", purchaseValue: "10000.00", margin: "2000.00", taxable: "2000.00", tax: "360.00" });

      // buyer return: the credit note carries the same tax; the margin report nets to zero
      const cn = await createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: inv.id, docDate: f.today, refundNow: true, paymentMethodId: f.cash, lines: [{ lineId: Number(l.id), quantity: 1, serials: [t.imei] }] }));
      const rl = await one<{ unit_tax: string; unit_price_exc: string; taxable: string }>(tx, sql`select unit_tax, unit_price_exc, dl.quantity * (dl.unit_price_exc - ${UNTAXED}) as taxable from document_lines dl where document_id = ${cn.id}`);
      expect(Number(rl.taxable)).toBe(2000); // the credit note takes back the same taxable value
      expect([Number(rl.unit_tax), Number(rl.unit_price_exc)]).toEqual([360, 12000]);
      expect(Number((await one<{ tax_amount: string }>(tx, sql`select tax_amount from documents where id = ${cn.id}`)).tax_amount)).toBe(360);
      const ms2 = await marginSchemeSales(tx, f.session, f.today, f.today);
      const net = ms2.rows.filter((r) => r.docId === inv.id || r.docId === cn.id);
      expect(net.length).toBe(2);
      expect(net.reduce((x, r) => x + Number(r.tax), 0)).toBeCloseTo(0, 4);
      expect(net.reduce((x, r) => x + Number(r.taxable), 0)).toBeCloseTo(0, 4);
      expect((await one<{ status: string }>(tx, sql`select status from product_serials where id = ${a.serialId}`)).status).toBe("in_stock");

      // sold again below the buy price (inclusive) → no tax at all, the customer pays the price
      const inv2 = await saveSaleTx(tx, f.session, sell(f, t.V, t.imei, 9500, "inclusive", 9500, t.cat));
      const l2 = await one<{ unit_tax: string; unit_price_inc: string; unit_price_exc: string }>(tx, sql`select unit_tax, unit_price_inc, unit_price_exc from document_lines where document_id = ${inv2.id}`);
      expect([Number(l2.unit_tax), Number(l2.unit_price_inc), Number(l2.unit_price_exc)]).toEqual([0, 9500, 9500]);

      // a phone NOT under the margin scheme is taxed on its whole price, as before
      const b = await buyDeviceTx(tx, f.session, f.buy({ brand: (await one<{ name: string }>(tx, sql`select b.name from products p join brands b on b.id = p.brand_id join product_serials ps on ps.product_id = p.id where ps.id = ${a.serialId}`)).name, marginScheme: false, pay: null }));
      const tb = await one<{ variation_id: number; serial_number: string }>(tx, sql`select variation_id, serial_number from product_serials where id = ${b.serialId}`);
      const inv3 = await saveSaleTx(tx, f.session, sell(f, Number(tb.variation_id), tb.serial_number, 11800, "inclusive", 11800, t.cat));
      const l3 = await one<{ id: number; unit_tax: string; unit_price_exc: string }>(tx, sql`select id, unit_tax, unit_price_exc from document_lines where document_id = ${inv3.id}`);
      expect([Number(l3.unit_tax), Number(l3.unit_price_exc)]).toEqual([1800, 10000]);
      expect((await tx.execute(sql`select 1 from used_margin_lines where document_line_id = ${l3.id}`)).length).toBe(0);
      const info3 = await usedInvoiceInfo(tx, f.bid, inv3.id);
      expect(info3?.hasMargin).toBe(false);
      expect(info3?.otherTax.reduce((x, c) => x + Number(c.amount), 0)).toBeCloseTo(1800, 2);
      expect(await stockDrift(tx, f.bid)).toEqual([]);
    });
  });

  it("ID proof photo required: the buy waits unlisted; listing and selling need the photo", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { idRequired: true });
      const r = await buyDeviceTx(tx, f.session, f.buy({ pay: null, marginScheme: false }));
      expect(r.listPending).toBe(true);
      expect((await one<{ listed: boolean }>(tx, sql`select listed from used_device_details where serial_id = ${r.serialId}`)).listed).toBe(false);
      await expect(tx.transaction((sp) => setListedTx(sp, f.session, r.serialId, true))).rejects.toThrow(/ID proof/);
      const ps = await one<{ variation_id: number; serial_number: string }>(tx, sql`select variation_id, serial_number from product_serials where id = ${r.serialId}`);
      await expect(tx.transaction((sp) => saveSaleTx(sp, f.session, sell(f, Number(ps.variation_id), ps.serial_number, 12000)))).rejects.toThrow(/ID proof/);
      await tx.execute(sql`insert into attachments (business_id, entity, entity_id, kind, storage_key, file_name, content_type, size) values (${f.bid}, 'used_device', ${r.serialId}, 'id_proof', 'k', 'id.jpg', 'image/jpeg', 10)`);
      await setListedTx(tx, f.session, r.serialId, true);
      const inv = await saveSaleTx(tx, f.session, sell(f, Number(ps.variation_id), ps.serial_number, 12000));
      expect(inv.id).toBeGreaterThan(0);
    });
  });

  it("return to seller with a part refund: the rest stays owed, or is written off", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      // paid 10,000 in full; the seller hands back 6,000 and owes the rest
      const a = await buyDeviceTx(tx, f.session, f.buy({ pay: { amount: 10000, paymentMethodId: f.cash, accountId: null } }));
      await expect(tx.transaction((sp) => returnToSellerTx(sp, f.session, returnSchema.parse({ serialId: a.serialId, refundAmount: 12000, paymentMethodId: f.cash })))).rejects.toThrow(/can't refund more/);
      const ra = await returnToSellerTx(tx, f.session, returnSchema.parse({ serialId: a.serialId, refundAmount: 6000, paymentMethodId: f.cash, rest: "owed" }));
      expect(ra).toMatchObject({ refunded: "6000.00", writtenOff: "0.00", sellerOwes: "4000.00" });
      const da = await one<{ grand_total: string; paid_total: string; payment_status: string }>(tx, sql`select grand_total, paid_total, payment_status from documents where id = ${ra.returnId}`);
      expect([Number(da.grand_total), Number(da.paid_total), da.payment_status]).toEqual([10000, 6000, "partial"]);
      const refund = await one<{ amount: string; direction: string }>(tx, sql`select p.amount, p.direction from payments p join payment_allocations pa on pa.payment_id = p.id where pa.document_id = ${ra.returnId}`);
      expect([Number(refund.amount), refund.direction]).toEqual([6000, "in"]);
      expect((await getDevice(tx, f.session, a.serialId))?.sellerReturn).toMatchObject({ refunded: "6000.0000" });

      // paid 4,000 of 10,000; the seller gives back 1,000 and we write off the other 3,000
      const b = await buyDeviceTx(tx, f.session, f.buy());
      const rb = await returnToSellerTx(tx, f.session, returnSchema.parse({ serialId: b.serialId, refundAmount: 1000, paymentMethodId: f.cash, rest: "write_off" }));
      expect(rb).toMatchObject({ refunded: "1000.00", writtenOff: "3000.00", sellerOwes: "0.00" });
      const db = await one<{ grand_total: string; paid_total: string; payment_status: string; discount_amount: string }>(tx, sql`select grand_total, paid_total, payment_status, discount_amount from documents where id = ${rb.returnId}`);
      expect([Number(db.grand_total), Number(db.paid_total), db.payment_status, Number(db.discount_amount)]).toEqual([7000, 7000, "paid", 3000]);
      const buy = await one<{ paid_total: string; payment_status: string }>(tx, sql`select paid_total, payment_status from documents where id = ${b.purchaseId}`);
      expect(buy.payment_status).toBe("paid"); // the unpaid 6,000 was cleared by the debit note
      expect((await one<{ status: string }>(tx, sql`select status from product_serials where id = ${b.serialId}`)).status).toBe("returned");
      expect(await stockDrift(tx, f.bid)).toEqual([]);
    });
  });

  it("editing the price paid goes through the ledger (serial event); lowering works too", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await buyDeviceTx(tx, f.session, f.buy({ pay: null }));
      await addRefurbishCostTx(tx, f.session, refurbishSchema.parse({ serialId: a.serialId, amount: 700, note: "Battery" }));
      await editBuyPriceTx(tx, f.session, { serialId: a.serialId, price: 8000 });
      await editBuyPriceTx(tx, f.session, { serialId: a.serialId, price: 8500 });
      const c = await one<{ unit_cost: string; layer_cost: string; buy_price: string; grand_total: string }>(tx, sql`
        select ps.unit_cost, l.unit_cost as layer_cost, u.buy_price, d.grand_total from product_serials ps join stock_layers l on l.id = ps.layer_id join used_device_details u on u.serial_id = ps.id join documents d on d.id = u.purchase_document_id where ps.id = ${a.serialId}`);
      expect([Number(c.unit_cost), Number(c.layer_cost), Number(c.buy_price), Number(c.grand_total)]).toEqual([9200, 9200, 8500, 8500]);
      const ev = await tx.execute<{ note: string }>(sql`select note from product_serial_events where serial_id = ${a.serialId} and event = 'cost_added' order by id`);
      expect(ev.map((e) => e.note)).toEqual(expect.arrayContaining([expect.stringMatching(/Refurbish/), "Price paid 10000.00 → 8000.00", "Price paid 8000.00 → 8500.00"]));
      expect(await stockDrift(tx, f.bid)).toEqual([]);
    });
  });

  it("refurbish paid in cash: cost onto the phone + a capitalised expense with its payment", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await buyDeviceTx(tx, f.session, f.buy({ pay: null }));
      const r = await addRefurbishCostTx(tx, f.session, refurbishSchema.parse({ serialId: a.serialId, amount: 1500, note: "Screen", paidNow: true, paymentMethodId: f.cash, paidTo: "Ravi Mobiles" }));
      expect(r.expense?.id).toBeGreaterThan(0);
      const e = await one<{ type: string; grand_total: string; paid_total: string; capitalised: string; category: string }>(tx, sql`
        select d.type, d.grand_total, d.paid_total, d.meta->>'capitalised' as capitalised, c.name as category from documents d join expense_categories c on c.id = d.expense_category_id where d.id = ${r.expense!.id}`);
      expect(e).toMatchObject({ type: "expense", capitalised: "true", category: "Refurbish (phone cost)" });
      expect([Number(e.grand_total), Number(e.paid_total)]).toEqual([1500, 1500]);
      const p = await one<{ direction: string; amount: string }>(tx, sql`select p.direction, p.amount from payments p join payment_allocations pa on pa.payment_id = p.id where pa.document_id = ${r.expense!.id}`);
      expect([p.direction, Number(p.amount)]).toEqual(["out", 1500]);
      expect(Number((await one<{ unit_cost: string }>(tx, sql`select unit_cost from product_serials where id = ${a.serialId}`)).unit_cost)).toBe(11500);
      await expect(tx.transaction((sp) => addRefurbishCostTx(sp, f.session, refurbishSchema.parse({ serialId: a.serialId, amount: 10, note: "x", paidNow: true })))).rejects.toThrow(/how it was paid/);
    });
  });

  it("the seller paid with two methods (Multi-pay), on the buy and later", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const bid = f.session.business!.id;
      const acc = Number((await one<{ id: number }>(tx, sql`insert into payment_accounts (business_id, name) values (${bid}, 'T-Split bank') returning id`)).id);
      const upi = Number((await one<{ id: number }>(tx, sql`insert into payment_methods (business_id, name, code, kind, default_account_id) values (${bid}, 'T-Split UPI', 't_split_upi', 'upi', ${acc}) returning id`)).id);
      const line = (paymentMethodId: number, amount: number) => ({ paymentMethodId, accountId: null, amount, referenceNo: null });
      const b = await buyDeviceTx(tx, f.session, f.buy({ pay: { amount: 4000, split: [line(f.cash, 1000), line(upi, 3000)] } }));
      const pays = async () => (await tx.execute<{ a: string }>(sql`select p.amount a from payments p join payment_allocations x on x.payment_id = p.id where x.document_id = ${b.purchaseId} order by p.id`)).map((r) => Number(r.a));
      expect(await pays()).toEqual([1000, 3000]);
      const r = await paySellerTx(tx, f.session, { serialId: b.serialId, amount: 6000, paymentMethodId: f.cash, accountId: null, referenceNo: null, split: [line(f.cash, 2000), line(upi, 4000)] });
      expect(r).toMatchObject({ paid: "6000.00", due: "0.00" });
      expect(await pays()).toEqual([1000, 3000, 2000, 4000]);
    });
  });

  it("pay the seller later; price hint and reports", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await buyDeviceTx(tx, f.session, f.buy({ pay: null }));
      const p1 = await paySellerTx(tx, f.session, { serialId: a.serialId, amount: 3000, paymentMethodId: f.cash, accountId: null, referenceNo: null });
      expect(p1).toMatchObject({ paid: "3000.00", due: "7000.00" });
      const p2 = await paySellerTx(tx, f.session, { serialId: a.serialId, amount: 99999, paymentMethodId: f.cash, accountId: null, referenceNo: null });
      expect(p2.due).toBe("0.00");
      await expect(tx.transaction((sp) => paySellerTx(sp, f.session, { serialId: a.serialId, amount: 1, paymentMethodId: f.cash, accountId: null, referenceNo: null }))).rejects.toThrow(/paid in full/);

      const t = await taxed(tx, f, a.serialId);
      await saveSaleTx(tx, f.session, sell(f, t.V, t.imei, 11800, "inclusive", 11800, t.cat));
      const brand = (await one<{ name: string }>(tx, sql`select b.name from products p join brands b on b.id = p.brand_id join product_serials ps on ps.product_id = p.id where ps.id = ${a.serialId}`)).name;
      await buyDeviceTx(tx, f.session, f.buy({ brand, pay: null, marginScheme: false }));
      const hint = await priceHint(tx, f.session, brand, "x 12", "128gb");
      expect(hint).toMatchObject({ sold: 1, inStock: 1, avgSell: "11800.00" });

      const stock = await usedStock(tx, f.session);
      expect(stock.rows.some((r) => r.brand === brand)).toBe(true);
      expect(stock.buckets.reduce((x, b) => x + b.count, 0)).toBe(stock.totals.count);
      const prof = await profitPerDevice(tx, f.session, f.today, f.today);
      const pr = prof.rows.find((r) => r.serialId === a.serialId)!;
      expect(pr.marginScheme).toBe(true);
      expect(Number(pr.profit)).toBeCloseTo(11800 - (1800 * 18) / 118 - 10000, 2); // tax only on the 1,800 margin
      const bs = await boughtSold(tx, f.session, f.today, f.today);
      expect(bs.totals.boughtCount).toBeGreaterThanOrEqual(2); expect(bs.totals.soldCount).toBeGreaterThanOrEqual(1);
      const bb = await byBrand(tx, f.session, f.today, f.today);
      expect(bb.find((r) => r.brand === brand)).toMatchObject({ bought: 2, sold: 1, inStock: 1 });
      const w = await usedDevicesWidgetData(tx, f.session);
      expect(w.inStock).toBeGreaterThanOrEqual(1); expect(w.soldThisMonth).toBeGreaterThanOrEqual(1);
    });
  });

  it("GL: a capitalised refurbish expense posts once (periodic closing stock offsets it); cancelled, it drops out", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await buyDeviceTx(tx, f.session, f.buy({ pay: null }));
      const r = await addRefurbishCostTx(tx, f.session, refurbishSchema.parse({ serialId: a.serialId, amount: 1500, note: "Screen", paidNow: true, paymentMethodId: f.cash }));
      const id = r.expense!.id;
      const [cat] = await tx.execute<{ id: number }>(sql`select expense_category_id::int id from documents where id = ${id}`);
      const rows = async () => (await tx.execute<{ key: string; amt: string }>(sql`select g.key, sum(g.amt)::text amt from ${glSql(f.bid)} g where g.src = 'doc' and g.src_id = ${id} group by g.key`))
        .reduce<Record<string, number>>((m, x) => ({ ...m, [x.key]: Number(x.amt) }), {});
      const gl = await rows();
      expect(gl[`expense:${cat!.id}`]).toBe(1500); // once, on its head: the phone's higher closing stock offsets it
      expect(gl["sys:stock_capitalised"]).toBeUndefined(); // no second stock posting (that counted it twice)
      expect(Object.values(gl).reduce((x, v) => x + v, 0)).toBeCloseTo(0, 4); // balanced
      // the profit report already leaves it out (reports/profit.ts CAPITALISED): same documents as the GL moves
      const [skip] = await tx.execute<{ n: number }>(sql`select count(*)::int n from documents d where d.id = ${id} and d.type = 'expense' and coalesce(d.meta->>'capitalised', '') <> 'true'`);
      expect(Number(skip!.n)).toBe(0);
      // cancelled: the derived rows go with it
      await tx.execute(sql`update documents set status = 'cancelled' where id = ${id}`);
      expect(await rows()).toEqual({});
    });
  });

  it("ESC/POS receipt: margin-scheme declaration printed, no GST breakup for the margin line", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await buyDeviceTx(tx, f.session, f.buy({ price: 10000, pay: null }));
      const t = await taxed(tx, f, a.serialId);
      const inv = await saveSaleTx(tx, f.session, sell(f, t.V, t.imei, 11800, "inclusive", 11800, t.cat));
      const text = (await saleReceiptText(tx, f.bid, inv.id))!;
      expect(text).toContain("Margin scheme");
      expect(text).toContain(`IMEI ${t.imei}`);
      expect(text).toContain("Rule 32(5)");
      expect(text).not.toMatch(/(CGST|SGST) \d+% \(incl/); // the margin line's tax is not shown to the buyer
      expect(text).not.toMatch(/^Tax:/m);
      // an ordinary taxed phone on the same printer: GST breakup, no declaration
      const b = await buyDeviceTx(tx, f.session, f.buy({ price: 10000, pay: null, marginScheme: false }));
      const t2 = await taxed(tx, f, b.serialId);
      const inv2 = await saveSaleTx(tx, f.session, sell(f, t2.V, t2.imei, 11800, "inclusive", 11800, t2.cat));
      const text2 = (await saleReceiptText(tx, f.bid, inv2.id))!;
      expect(text2).toMatch(/CGST 9% \(incl\.\)\s+900\.00/);
      expect(text2).not.toContain("Rule 32(5)");
      expect(text2).not.toContain("Margin scheme");
    });
  });

  it("renderBill: line notes, tax lines and a declaration wrap to the paper width", () => {
    const out = renderBill({ businessName: "Shop", locationName: "Main", address: "", docNo: "INV-1", tokenNo: null, docDate: new Date("2026-11-12T10:00:00Z"), customerName: null,
      lines: [{ name: "Phone X", qty: "1", price: "11800", total: "11800", note: "Used device · IMEI 123 · Margin scheme" }], subtotal: "11800", discount: "0", tax: "274.58", grandTotal: "11800",
      payments: [], change: "0", footerText: "", taxLines: [], declaration: "Second-hand goods sold under the margin scheme (Rule 32(5), CGST Rules): GST is charged on the margin only." });
    expect(out).toContain("  Used device · IMEI 123 · Margin scheme");
    expect(out).not.toContain("Tax:");
    for (const l of out.split("\n")) expect(l.length).toBeLessThanOrEqual(48);
    expect(out).toContain("Rule 32(5)");
  });
});
