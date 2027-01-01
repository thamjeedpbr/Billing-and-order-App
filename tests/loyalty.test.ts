import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import type { LoyaltySnapshot } from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, type Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema, cancelSaleTx } from "../src/lib/services/sale-post";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { billPoints, lineRate, loyaltySettings, loyaltyText, maxRedeemPoints, DEFAULT_LOYALTY } from "../src/lib/loyalty-config";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

const snap = (p: Partial<LoyaltySnapshot> = {}): LoyaltySnapshot => ({ earnPoints: "1", earnPer: "100", count: "exc", rounding: "whole", minBill: "0", when: "billed", rules: [], ...p });

// ───────────────────────────── the sums (no database) ─────────────────────────────
describe("loyalty points sums (modules/loyalty.md §3)", () => {
  it("base rate, rounded down once for the whole bill", () => {
    expect(billPoints(snap(), [{ amount: 1050, categoryId: null, subCategoryId: null }], { counted: 1050 }).toNumber()).toBe(10);
    expect(billPoints(snap({ rounding: "2dp" }), [{ amount: 1055, categoryId: null, subCategoryId: null }], { counted: 1055 }).toNumber()).toBe(10.55);
    // many small lines are summed before rounding (3 × 0.5 = 1.5 → 1, not 0)
    expect(billPoints(snap(), [50, 50, 50].map((a) => ({ amount: a, categoryId: null, subCategoryId: null })), { counted: 150 }).toNumber()).toBe(1);
  });

  it("category rules: replace, extra on top, zero = nothing, sub-category beats category", () => {
    const s = snap({ rules: [
      { id: 1, categoryId: 10, subCategoryId: null, earnPoints: "2", earnPer: "100", mode: "extra" },     // accessories: 1 + 2
      { id: 2, categoryId: 20, subCategoryId: null, earnPoints: "0", earnPer: "100", mode: "replace" },   // recharge: nothing
      { id: 3, categoryId: 30, subCategoryId: null, earnPoints: "5", earnPer: "100", mode: "replace" },   // mobiles: 5
      { id: 4, categoryId: 30, subCategoryId: 31, earnPoints: "2", earnPer: "100", mode: "replace" },     // refurbished mobiles: 2
    ] });
    expect(lineRate(s, { categoryId: 10, subCategoryId: null }).toNumber()).toBe(0.03);
    expect(lineRate(s, { categoryId: 20, subCategoryId: null }).toNumber()).toBe(0);
    expect(lineRate(s, { categoryId: 30, subCategoryId: 32 }).toNumber()).toBe(0.05);
    expect(lineRate(s, { categoryId: 30, subCategoryId: 31 }).toNumber()).toBe(0.02);
    expect(lineRate(s, { categoryId: 99, subCategoryId: null }).toNumber()).toBe(0.01);
    // the mock-up's bill: phone 11,000 (base) + case 450 + charger 1,000 (accessories, +2) + recharge 299 (none)
    const pts = billPoints({ ...s, rules: s.rules.filter((r) => r.id <= 2) }, [
      { amount: 11000, categoryId: 99, subCategoryId: null }, { amount: 450, categoryId: 10, subCategoryId: null },
      { amount: 1000, categoryId: 10, subCategoryId: null }, { amount: 299, categoryId: 20, subCategoryId: null }], { counted: 12749 });
    expect(pts.toNumber()).toBe(153); // 110 + 13.5 + 30 + 0 = 153.5 → 153
  });

  it("minimum bill, a scaling factor, and never below zero", () => {
    expect(billPoints(snap({ minBill: "200" }), [{ amount: 150, categoryId: null, subCategoryId: null }], { counted: 150 }).toNumber()).toBe(0);
    expect(billPoints(snap(), [{ amount: 1000, categoryId: null, subCategoryId: null }], { counted: 900, factor: 0.9 }).toNumber()).toBe(9);
    expect(billPoints(snap(), [{ amount: -500, categoryId: null, subCategoryId: null }], { counted: 100 }).toNumber()).toBe(0);
  });

  it("redeem limit: nothing below the minimum; else capped by the share of the bill, in steps", () => {
    const cfg = { pointValue: 1, minRedeem: 100, redeemStep: 10, maxSharePct: 50 };
    expect(maxRedeemPoints(cfg, 60, 1000).toNumber()).toBe(0);
    expect(maxRedeemPoints(cfg, 1393, 12749).toNumber()).toBe(1390); // the balance, in steps of 10
    expect(maxRedeemPoints(cfg, 1393, 1789).toNumber()).toBe(890);   // 50 % of 1,789 = 894.5 → 890
    expect(maxRedeemPoints({ ...cfg, pointValue: 0.25 }, 1000, 100).toNumber()).toBe(200); // ₹50 ÷ 0.25
  });

  it("the printed points line: used, earned, or both; nothing when neither", () => {
    expect(loyaltyText({ used: "300", earned: "2", balance: "1302" })).toBe("You used 300 points, earned 2 - balance 1,302");
    expect(loyaltyText({ used: "300", earned: "0", balance: "0" })).toBe("You used 300 points - balance 0");
    expect(loyaltyText({ used: "0", earned: "12", balance: "1252" })).toBe("You earned 12 points - balance 1,252");
    expect(loyaltyText({ used: "0", earned: "0", balance: "5" })).toBeNull();
  });
  it("settings never trust the stored json", () => {
    const v = loyaltySettings({ loyalty: { earnPoints: "x", earnPer: -5, count: "weird", maxSharePct: 500, channels: { pos: false } } as unknown as Record<string, unknown> });
    expect(v.earnPoints).toBe(DEFAULT_LOYALTY.earnPoints);
    expect(v.earnPer).toBeGreaterThan(0);
    expect(v.count).toBe("exc");
    expect(v.maxSharePct).toBe(100);
    expect(v.channels.pos).toBe(false);
    expect(v.channels.counter).toBe(true);
    expect(v.startedAt).toBeNull();
  });
});

// ───────────────────────────── against the database (rolled back) ─────────────────────────────
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
process.env.DB_CRED_KEY ??= Buffer.from(Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx, loyalty: Record<string, unknown> = {}, opts: { on?: boolean } = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const settings = { ...(business.settings ?? {}), loyalty: { ...DEFAULT_LOYALTY, startedAt: new Date(Date.now() - 3600_000).toISOString(), ...loyalty } };
  const enabledModules = { ...(business.enabledModules ?? {}), loyalty: opts.on !== false };
  // the engine reads the business row itself (payments change outside a session)
  await tx.execute(sql`update businesses set settings = ${JSON.stringify(settings)}::jsonb, enabled_modules = ${JSON.stringify(enabledModules)}::jsonb where id = ${bid}`);
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const L = Number(loc!.id);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
  const U = Number(usr!.id);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, U) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const session = {
    user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L },
    business: { ...business, enabledModules, settings },
    permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L],
  } as unknown as Session;
  const tag = Math.floor(Math.random() * 1e8);
  const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${"T-Loyal " + tag}, '9000077777') returning id`);
  const C = Number(cust!.id);
  const category = async (name: string, parentId: number | null = null) => {
    const [c] = await tx.execute<{ id: number }>(sql`insert into categories (business_id, name, parent_id) values (${bid}, ${name + tag}, ${parentId}) returning id`);
    return Number(c!.id);
  };
  const product = async (name: string, price: number, categoryId: number | null = null) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, category_id) values (${bid}, ${name}, ${name + tag}, ${unit!.id}, ${categoryId}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${bid}, ${p!.id}, ${name + tag}, ${price}, ${price}) returning id`);
    const pr = { productId: Number(p!.id), variationId: Number(v!.id) };
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"r" + Math.random()}, ${bid}, ${L}, 'purchase', 'received', now(), ${U}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${pr.productId}, ${pr.variationId}, 50) returning id`);
    await receiveStock(tx, { businessId: bid, locationId: L, variationId: pr.variationId, productId: pr.productId, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: U, type: "purchase", qty: 50, unitCost: price / 2 });
    return pr;
  };
  const bill = (lines: Array<{ variationId: number; quantity: number; unitPrice: number }>, paid: number | null, contactId = C) => saveSaleTx(tx, session, saleSchema.parse({
    status: "final", subType: "invoice", contactId, locationId: L, lines, payments: paid ? [{ paymentMethodId: Number(cash!.id), accountId: null, amount: paid }] : [] }));
  const points = async (contactId = C) => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum(points), 0)::text v from loyalty_entries where contact_id = ${contactId}`))[0]!.v);
  const ofBill = async (docId: number) => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum(points), 0)::text v from loyalty_entries where source_type = 'document' and source_id = ${docId}`))[0]!.v);
  return { bid, L, C, U, session, cash: Number(cash!.id), category, product, bill, points, ofBill };
}

run("loyalty points (database)", () => {
  it("a bill earns at the base rate; a second sync changes nothing; a return takes back its share; cancel takes it all", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const item = await f.product("T-LItem", 250);
      const sale = await f.bill([{ variationId: item.variationId, quantity: 4, unitPrice: 250 }], 1000);
      expect(await f.ofBill(sale.id)).toBe(10); // 1,000 → 10 points
      const { syncDocumentLoyalty } = await import("../src/lib/services/loyalty");
      expect((await syncDocumentLoyalty(tx, f.bid, sale.id)).changed).toBe(0);
      const [line] = await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${sale.id}`);
      await createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: sale.id, docDate: today, lines: [{ lineId: line!.id, quantity: 2 }] }));
      expect(await f.ofBill(sale.id)).toBe(5);
      const other = await f.bill([{ variationId: item.variationId, quantity: 2, unitPrice: 250 }], 500);
      expect(await f.points()).toBe(10); // 5 left on the first + 5 on this one
      await cancelSaleTx(tx, f.session, other.id, "test");
      expect(await f.ofBill(other.id)).toBe(0);
      expect(await f.points()).toBe(5);
    });
  });

  it("category rules: extra on top, zero earns nothing", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const acc = await f.category("T-Acc"), rech = await f.category("T-Rech");
      const { saveLoyaltyRule, loyaltyRuleSchema } = await import("../src/lib/services/loyalty");
      await saveLoyaltyRule(tx, f.session, loyaltyRuleSchema.parse({ categoryId: acc, earnPoints: 2, earnPer: 100, mode: "extra" }));
      await saveLoyaltyRule(tx, f.session, loyaltyRuleSchema.parse({ categoryId: rech, earnPoints: 0, earnPer: 100, mode: "replace" }));
      await tx.execute(sql`update loyalty_rules set created_at = now() - interval '1 minute' where business_id = ${f.bid}`);
      const phone = await f.product("T-LPhone", 1000), cs = await f.product("T-LCase", 500, acc), rc = await f.product("T-LRech", 300, rech);
      const sale = await f.bill([{ variationId: phone.variationId, quantity: 1, unitPrice: 1000 }, { variationId: cs.variationId, quantity: 1, unitPrice: 500 }, { variationId: rc.variationId, quantity: 1, unitPrice: 300 }], 1800);
      expect(await f.ofBill(sale.id)).toBe(25); // 10 + 15 + 0
      // a duplicate rule on the same category and dates is refused
      await expect(saveLoyaltyRule(tx, f.session, loyaltyRuleSchema.parse({ categoryId: acc, earnPoints: 1, earnPer: 100, mode: "extra" }))).rejects.toThrow(/already a rule/);
    });
  });

  it("nothing for walk-in, before the start, with the module off, or on a switched-off channel", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { channels: { ...DEFAULT_LOYALTY.channels, counter: false } });
      const item = await f.product("T-LOff", 500);
      const sale = await f.bill([{ variationId: item.variationId, quantity: 2, unitPrice: 500 }], 1000);
      expect(await f.ofBill(sale.id)).toBe(0);
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx, { startedAt: null });
      const item = await f.product("T-LNotStarted", 500);
      expect(await f.ofBill((await f.bill([{ variationId: item.variationId, quantity: 2, unitPrice: 500 }], 1000)).id)).toBe(0);
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx, {}, { on: false });
      const item = await f.product("T-LModOff", 500);
      expect(await f.ofBill((await f.bill([{ variationId: item.variationId, quantity: 2, unitPrice: 500 }], 1000)).id)).toBe(0);
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [walkIn] = await tx.execute<{ id: number }>(sql`select id::int from contacts where business_id = ${f.bid} and is_default limit 1`);
      const item = await f.product("T-LWalk", 500);
      const sale = await f.bill([{ variationId: item.variationId, quantity: 2, unitPrice: 500 }], 1000, walkIn!.id);
      expect(await f.ofBill(sale.id)).toBe(0);
    });
  });

  it("earn when fully paid: a credit bill earns once the money is in", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { when: "paid" });
      const item = await f.product("T-LCredit", 500);
      const sale = await f.bill([{ variationId: item.variationId, quantity: 2, unitPrice: 500 }], 400);
      expect(await f.ofBill(sale.id)).toBe(0);
      // pay the rest straight against the bill, as the payment services do (allocation + refreshPaid)
      const [p] = await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, contact_id, payment_method_id, direction, amount, paid_at, created_by)
        values (${f.bid}, ${f.L}, ${f.C}, ${f.cash}, 'in', 600, now(), ${f.U}) returning id`);
      await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${p!.id}, ${sale.id}, 600)`);
      const { refreshPaid } = await import("../src/lib/services/documents");
      await refreshPaid(tx, sale.id);
      expect(await f.ofBill(sale.id)).toBe(10);
    });
  });

  it("add and deduct by hand; a deduction can't go below zero", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { adjustLoyaltyPoints, adjustSchema, loyaltyOverview } = await import("../src/lib/services/loyalty");
      await adjustLoyaltyPoints(tx, f.session, adjustSchema.parse({ contactId: f.C, direction: "add", points: 100, note: "Birthday bonus" }));
      await expect(adjustLoyaltyPoints(tx, f.session, adjustSchema.parse({ contactId: f.C, direction: "deduct", points: 150, note: "Too much" }))).rejects.toThrow(/only 100/);
      const r = await adjustLoyaltyPoints(tx, f.session, adjustSchema.parse({ contactId: f.C, direction: "deduct", points: 40, note: "Correction" }));
      expect(new Decimal(r.balance).toNumber()).toBe(60);
      const o = await loyaltyOverview(tx, f.bid, f.C);
      expect(Number(o.balance)).toBe(60);
      expect(o.history.map((x) => Number(x.balance))).toEqual([60, 100]);
    });
  });

  it("rates are frozen on the bill: changing the rate later does not change its points on a return", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const item = await f.product("T-LFrozen", 500);
      const sale = await f.bill([{ variationId: item.variationId, quantity: 4, unitPrice: 500 }], 2000);
      expect(await f.ofBill(sale.id)).toBe(20);
      // the owner triples the rate
      await tx.execute(sql`update businesses set settings = jsonb_set(settings, '{loyalty,earnPoints}', '3'::jsonb) where id = ${f.bid}`);
      const [line] = await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${sale.id}`);
      await createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: sale.id, docDate: today, lines: [{ lineId: line!.id, quantity: 1 }] }));
      expect(await f.ofBill(sale.id)).toBe(15); // still 1 per 100 on what is left (1,500)
    });
  });
});
