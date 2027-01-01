import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, stockDrift, type Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { addSerialsSchema, addSerialsToStockTx, renameSerialSchema, renameSerialTx, setSerialStatusTx, setStatusSchema, untrackedOnHand } from "../src/lib/services/serial-edit";
import { buyDeviceTx, buySchema, buyerReturnSchema, buyerReturnTx, cleanDeviceFilter, getDevice, listDevices } from "../src/lib/services/used-devices";
import { DEFAULT_SETTINGS } from "../src/lib/services/used-devices-config";
import { serialNote } from "../src/lib/serials";
import { walletBalance } from "../src/lib/services/customer-balance";

// createAdjustmentTx (lost write-off) sits in a "use server" file and checks the session was issued by getSession()
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * Serials / IMEI parity with Quikpair (docs/25 M0 polish, modules/used-devices.md §3): "require serial when selling",
 * return unit checks, rename, add serials to stock on hand, status by hand, used-phone buyer return with a restocking
 * fee, list filters. Each test runs in a rolled-back transaction against TEST_DATABASE_URL.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

function imei(): string {
  const body = "35" + Array.from({ length: 12 }, () => Math.floor(Math.random() * 10)).join("");
  let sum = 0;
  for (let i = 0; i < 14; i++) { let d = Number(body[13 - i]); if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } sum += d; }
  return body + String((10 - (sum % 10)) % 10);
}

async function fixture(tx: Tx, o: { requireSerial?: boolean } = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = Number(business.id);
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const settings = { ...(business.settings ?? {}) } as Record<string, unknown>;
  const pos = { ...((settings.pos as Record<string, unknown>) ?? {}) };
  pos.require_serial = o.requireSerial !== false; // the setting is opt-in; these tests switch it on unless asked not to
  const session = {
    user: { ...userRow, maxSalesDiscountPercent: null },
    business: { ...business, transactionEditDays: 30, enabledModules: { ...(business.enabledModules ?? {}), used_devices: true }, settings: { ...settings, pos, used_devices: { ...DEFAULT_SETTINGS, idRequired: false } }, supplierBillRequired: false },
    permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)],
  } as unknown as Session;
  const L = Number(loc!.id);
  const U = Number(user.id);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  // a serialised product with stock: `tracked` units with serials, `plain` units without (stock from before tracking)
  const product = async (tracked: string[], plain = 0) => {
    const name = "T-ser-" + Math.floor(Math.random() * 1e9);
    const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, enable_serial_numbers) values (${bid}, ${name}, ${name}, ${unit!.id}, true) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${bid}, ${p!.id}, ${name}, 1000, 1000) returning id`);
    const P = Number(p!.id), V = Number(v!.id);
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${L}, 'purchase', 'received', now(), ${U}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${P}, ${V}, ${tracked.length + plain}) returning id`);
    const at = { businessId: bid, locationId: L, variationId: V, productId: P, createdBy: U, movedAt: new Date(), documentId: Number(d!.id), documentLineId: Number(l!.id) };
    if (tracked.length) await receiveStock(tx, { ...at, type: "purchase", qty: tracked.length, unitCost: 600, serials: tracked.map((n) => ({ number: n })) });
    if (plain) await receiveStock(tx, { ...at, type: "purchase", qty: plain, unitCost: 600 });
    return { P, V };
  };
  const sale = (V: number, qty: number, serials?: string[], price = 1000) => saleSchema.parse({
    id: null, status: "final", subType: "invoice", contactId: null, locationId: L, docDate: null,
    lines: [{ variationId: V, quantity: qty, unitPrice: price, priceMode: "inclusive", serials, taxCategoryId: null }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: price * qty }],
  });
  const level = async (V: number) => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${V} and location_id = ${L}`))[0]?.q ?? 0);
  const serial = async (n: string) => (await tx.execute<{ id: number; status: string; serial_number: string; layer_id: number | null }>(sql`select id::int, status, serial_number, layer_id::int from product_serials where business_id = ${bid} and serial_number = ${n}`))[0];
  const balanced = async (V: number) => expect(await stockDrift(tx, bid, [{ variationId: V, locationId: L }])).toEqual([]);
  return { session, bid, L, U, today, cash: Number(cash!.id), product, sale, level, serial, balanced };
}

run("serials parity", () => {
  it("serialNote prints IMEI for 15-digit numbers, S/N otherwise", () => {
    expect(serialNote(["356938035643809"])).toBe("IMEI 356938035643809");
    expect(serialNote(["AB12", "CD34"])).toBe("S/N AB12, CD34");
    expect(serialNote([])).toBeNull();
  });

  it("require serial (default on) refuses an untracked sale of a tracked product; off lets FIFO pick", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = imei(), b = imei();
      const { V } = await f.product([a, b]);
      await expect(saveSaleTx(tx, f.session, f.sale(V, 1))).rejects.toThrow(/pick the serial/);
      const ok = await saveSaleTx(tx, f.session, f.sale(V, 1, [b]));
      expect(ok.id).toBeGreaterThan(0);
      expect((await f.serial(b))!.status).toBe("sold");

      const g = await fixture(tx, { requireSerial: false });
      await saveSaleTx(tx, g.session, g.sale(V, 1));
      expect((await f.serial(a))!.status).toBe("sold"); // the engine marked the unit it took
      await f.balanced(V);
    });
  });

  it("a sales return takes only the units sold on that line, one per unit", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [a, b, c] = [imei(), imei(), imei()];
      const { V } = await f.product([a, b, c]);
      const inv = await saveSaleTx(tx, f.session, f.sale(V, 2, [a, b]));
      const [line] = await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${inv.id}`);
      const ret = (qty: number, serials?: string[]) => createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: inv.id, docDate: f.today, refundNow: true, paymentMethodId: f.cash, lines: [{ lineId: line!.id, quantity: qty, serials }] }));
      await expect(ret(1)).rejects.toThrow(/pick which unit/);
      await expect(ret(1, [c])).rejects.toThrow(/was not sold on this line/);
      await expect(ret(2, [a])).rejects.toThrow(/must match/);
      await expect(ret(2, [a, a])).rejects.toThrow(/entered twice/);
      const r = await ret(1, [b]);
      expect(r.id).toBeGreaterThan(0);
      expect((await f.serial(b))!.status).toBe("in_stock");
      expect((await f.serial(a))!.status).toBe("sold");
      await expect(ret(1, [b])).rejects.toThrow(/already back|not sold/);
      await f.balanced(V);
    });
  });

  it("rename keeps serials unique, follows onto the bill and writes the audit log", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [a, b] = [imei(), imei()];
      const { V } = await f.product([a, b]);
      const inv = await saveSaleTx(tx, f.session, f.sale(V, 1, [a]));
      const sa = (await f.serial(a))!;
      const rename = (number: string, which = 1) => renameSerialTx(tx, f.session, renameSerialSchema.parse({ serialId: sa.id, which, number, reason: "Typo at purchase" }));
      await expect(rename(b)).rejects.toThrow(/already used by another unit/);
      await expect(rename(a)).rejects.toThrow(/already has/);
      await expect(rename(b, 2)).rejects.toThrow(/already used/); // IMEI 2 is unique against every IMEI 1 too
      const fixed = imei();
      await rename(fixed);
      expect(await f.serial(a)).toBeUndefined();
      expect((await f.serial(fixed))!.status).toBe("sold");
      const [dl] = await tx.execute<{ serial_numbers: string[] }>(sql`select serial_numbers from document_lines where document_id = ${inv.id}`);
      expect(dl!.serial_numbers).toEqual([fixed]);
      const [log] = await tx.execute<{ action: string; changes: { from: string; to: string } }>(sql`select action, changes from audit_logs where entity = 'product_serial' and entity_id = ${sa.id} order by id desc limit 1`);
      expect(log).toMatchObject({ action: "renamed", changes: { from: a, to: fixed } });
      const [ev] = await tx.execute<{ event: string }>(sql`select event from product_serial_events where serial_id = ${sa.id} order by id desc limit 1`);
      expect(ev!.event).toBe("renamed");
    });
  });

  it("add serials to stock on hand: capped at the untracked qty, no quantity change", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = imei();
      const { V } = await f.product([a], 3);
      expect(await f.level(V)).toBe(4);
      expect(await untrackedOnHand(tx, f.bid, V, f.L)).toBe(3);
      const add = (list: string[]) => addSerialsToStockTx(tx, f.session, addSerialsSchema.parse({ variationId: V, locationId: f.L, serials: list.join("\n") }));
      await expect(add([imei(), imei(), imei(), imei()])).rejects.toThrow();
      await expect(add([a])).rejects.toThrow(); // already in stock
      const [x, y] = [imei(), imei()];
      expect((await add([x, y])).added).toBe(2);
      expect(await f.level(V)).toBe(4);
      expect(await untrackedOnHand(tx, f.bid, V, f.L)).toBe(1);
      expect((await f.serial(x))!.status).toBe("in_stock");
      // each new serial got its own qty-1 batch
      const [lay] = await tx.execute<{ q: string }>(sql`select l.qty_remaining::text q from stock_layers l join product_serials ps on ps.layer_id = l.id where ps.serial_number = ${y}`);
      expect(Number(lay!.q)).toBe(1);
      // and can now be sold by its number
      await saveSaleTx(tx, f.session, f.sale(V, 1, [y]));
      expect((await f.serial(y))!.status).toBe("sold");
      await f.balanced(V);
    });
  });

  it("status by hand: damaged / back in stock keeps the qty; a lost write-off posts an adjustment", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [a, b] = [imei(), imei()];
      const { V } = await f.product([a, b]);
      const sa = (await f.serial(a))!;
      const set = (serialId: number, status: "in_stock" | "damaged" | "lost", writeOff = false) => setSerialStatusTx(tx, f.session, setStatusSchema.parse({ serialId, status, reason: "Dropped", writeOff }));
      await set(sa.id, "damaged");
      expect((await f.serial(a))!.status).toBe("damaged");
      expect(await f.level(V)).toBe(2);
      await expect(saveSaleTx(tx, f.session, f.sale(V, 1, [a]))).rejects.toThrow();
      await set(sa.id, "in_stock");
      expect((await f.serial(a))!.status).toBe("in_stock");
      const reason = await tx.execute<{ id: number }>(sql`select id from stock_adjustment_reasons where business_id = ${f.bid} and direction in ('out','both') and is_active limit 1`);
      if (!reason.length) await tx.execute(sql`insert into stock_adjustment_reasons (business_id, name, direction) values (${f.bid}, 'Lost', 'out')`);
      const sb = (await f.serial(b))!;
      const r = await set(sb.id, "lost", true);
      expect(r.adjustment?.id).toBeGreaterThan(0);
      expect((await f.serial(b))!.status).toBe("lost");
      expect(await f.level(V)).toBe(1);
      await f.balanced(V);
    });
  });

  it("used phone buyer return: restocking fee kept, cash back, relisted, history written", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const n = imei();
      const bought = await buyDeviceTx(tx, f.session, buySchema.parse({
        locationId: f.L, docDate: f.today, imei: n, brand: "TestBrand" + Math.floor(Math.random() * 1e6), model: "X 12", storage: "128GB", colour: "Black", batteryHealth: 88,
        included: [], condition: {}, seller: { name: "Ravi Seller", mobile: "98" + Math.floor(1e7 + Math.random() * 9e7) }, idProofType: "Aadhaar", idProofNumber: "1234", declaration: true,
        price: 10000, pay: { amount: 10000, paymentMethodId: f.cash, accountId: null }, listed: true, marginScheme: false,
      }));
      const [ps] = await tx.execute<{ variation_id: number }>(sql`select variation_id::int from product_serials where id = ${bought.serialId}`);
      const inv = await saveSaleTx(tx, f.session, f.sale(ps!.variation_id, 1, [n], 12000));
      expect((await getDevice(tx, f.session, bought.serialId))!.status).toBe("sold");

      await expect(buyerReturnTx(tx, f.session, buyerReturnSchema.parse({ serialId: bought.serialId, refundTo: "wallet", paymentMethodId: f.cash }))).rejects.toThrow(/walk-in/);
      await expect(buyerReturnTx(tx, f.session, buyerReturnSchema.parse({ serialId: bought.serialId, restockingFee: 13000, refundTo: "cash", paymentMethodId: f.cash }))).rejects.toThrow(/restocking fee/);
      const r = await buyerReturnTx(tx, f.session, buyerReturnSchema.parse({ serialId: bought.serialId, restockingFee: 500, refundTo: "cash", paymentMethodId: f.cash, relist: true, condition: "good", note: "Did not like the colour" }));
      expect(r).toMatchObject({ total: "11500.00", fee: "500.00", refunded: "11500.00", listed: true });
      const [cn] = await tx.execute<{ type: string; parent_id: number; grand_total: string; paid_total: string; meta: { restockingFee: string } }>(sql`select type, parent_id::int, grand_total::text, paid_total::text, meta from documents where id = ${r.returnId}`);
      expect(cn).toMatchObject({ type: "sale_return", parent_id: inv.id });
      expect([Number(cn!.grand_total), Number(cn!.paid_total)]).toEqual([11500, 11500]);
      expect(cn!.meta.restockingFee).toBe("500.00");
      const dev = (await getDevice(tx, f.session, bought.serialId))!;
      expect(dev.status).toBe("in_stock");
      expect(dev.listed).toBe(true);
      const ev = await tx.execute<{ event: string; note: string }>(sql`select event, note from product_serial_events where serial_id = ${bought.serialId} order by id desc limit 1`);
      expect(ev[0]).toMatchObject({ event: "buyer_returned" });
      expect(ev[0]!.note).toMatch(/Restocking fee 500/);
      await expect(buyerReturnTx(tx, f.session, buyerReturnSchema.parse({ serialId: bought.serialId, refundTo: "credit" }))).rejects.toThrow(/Only a sold phone/);
      await f.balanced(ps!.variation_id);
    });
  });

  it("used phone buyer return to the wallet: the credit becomes the customer's advance, kept aside", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const n = imei();
      const bought = await buyDeviceTx(tx, f.session, buySchema.parse({
        locationId: f.L, docDate: f.today, imei: n, brand: "TestBrand" + Math.floor(Math.random() * 1e6), model: "X 10", storage: "64GB", colour: "Red", batteryHealth: 90,
        included: [], condition: {}, seller: { name: "Seller W", mobile: "96" + Math.floor(1e7 + Math.random() * 9e7) }, idProofType: "Aadhaar", idProofNumber: "1", declaration: true,
        price: 8000, pay: { amount: 8000, paymentMethodId: f.cash, accountId: null }, listed: true, marginScheme: false,
      }));
      const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${f.bid}, 'customer', 'Buyer W', ${"95" + Math.floor(1e7 + Math.random() * 9e7)}) returning id::int`);
      const [ps] = await tx.execute<{ variation_id: number }>(sql`select variation_id::int from product_serials where id = ${bought.serialId}`);
      await saveSaleTx(tx, f.session, { ...f.sale(ps!.variation_id, 1, [n], 9000), contactId: cust!.id });
      const before = Number(await walletBalance(tx, cust!.id));
      const r = await buyerReturnTx(tx, f.session, buyerReturnSchema.parse({ serialId: bought.serialId, restockingFee: 1000, refundTo: "wallet", paymentMethodId: f.cash, relist: false, condition: "damaged" }));
      expect(r).toMatchObject({ total: "8000.00", toWallet: "8000.00", refunded: "0.00", listed: false });
      expect(Number(await walletBalance(tx, cust!.id)) - before).toBeCloseTo(8000, 2);
      const [cn] = await tx.execute<{ paid_total: string }>(sql`select paid_total::text from documents where id = ${r.returnId}`);
      expect(Number(cn!.paid_total)).toBe(8000);
      const dev = (await getDevice(tx, f.session, bought.serialId))!;
      expect([dev.status, dev.listed]).toEqual(["in_stock", false]);
      await f.balanced(ps!.variation_id);
    });
  });

  it("used phones list: filters by seller name, unpaid seller and price", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const seller = "Zed Q" + Math.floor(Math.random() * 1e6);
      const b = await buyDeviceTx(tx, f.session, buySchema.parse({
        locationId: f.L, docDate: f.today, imei: imei(), brand: "TestBrand" + Math.floor(Math.random() * 1e6), model: "X 9", storage: "64GB", colour: "Blue", batteryHealth: 80,
        included: [], condition: {}, seller: { name: seller, mobile: "97" + Math.floor(1e7 + Math.random() * 9e7) }, idProofType: "Aadhaar", idProofNumber: "1", declaration: true,
        price: 5000, pay: { amount: 1000, paymentMethodId: f.cash, accountId: null }, listed: true, askingPrice: 7000, marginScheme: false,
      }));
      const has = async (raw: Record<string, unknown>) => (await listDevices(tx, f.session, cleanDeviceFilter({ tab: "in_stock", ...raw }))).rows.some((x) => x.serialId === b.serialId);
      expect(await has({ q: seller })).toBe(true);
      expect(await has({ q: seller, due: "1" })).toBe(true);
      expect(await has({ q: seller, priceMin: 6000, priceMax: 8000 })).toBe(true);
      expect(await has({ q: seller, priceMin: 7500 })).toBe(false);
      expect(await has({ q: seller, days: 30 })).toBe(false);
    });
  });
});
