import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { issueStock, receiveStock, stockDrift, type Tx } from "../src/lib/services/stock";
import { saveSaleTx, cancelSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createTransfer, receiveTransfer, cancelTransfer } from "../src/lib/services/inventory";
import { createPurchase, receivePurchase, changePurchaseStatus, addPurchasePayment } from "../src/lib/services/purchases";
import { assertRefundCap } from "../src/lib/services/refund-cap";
import { saveProduction, cancelProduction } from "../src/lib/services/manufacturing";
import { createProduct, updateProduct } from "../src/lib/services/products";

/**
 * Stock through the real services (server actions included), not the engine alone. Each test runs in one transaction
 * that is rolled back: getDb() is mocked to hand the actions that transaction (their own db.transaction becomes a
 * savepoint) and requirePermission() to return a test session with every permission. STOCK_SELF_CHECK=1 (vitest config)
 * makes every engine call assert level = Σ movements = Σ batches; the tests check it again at the end of each step.
 */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  return { ...m, getSession: get, requireSession: get, requirePermission: async (key: string, ctx?: { locationId?: number }) => {
    if (!m.can(h.session as Session, key, ctx)) throw new m.ForbiddenError(key);
    return h.session as Session;
  } };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)

async function inRollback(fn: (tx: Tx, f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx, await fixture(tx)); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { h.tx = null; h.session = null; await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const [loc2] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name) values (${bid}, ${"T" + Math.floor(Math.random() * 1e6)}, 'T-godown') returning id`);
  const L1 = Number(loc!.id), L2 = Number(loc2!.id);
  const [u] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
  const user = (await tx.query.users.findFirst({ where: (x, { eq }) => eq(x.id, Number(u!.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  h.session = {
    user: { ...user, maxSalesDiscountPercent: null },
    business: { ...business, enabledModules: { ...(business.enabledModules as object), manufacturing: true }, transactionEditDays: 30 },
    permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L1, L2],
  } as unknown as Session;
  const session = h.session as Session;

  /** A product (single variation); `from` = cut to order from that variation × factor. */
  const product = async (name: string, opts: { manageStock?: boolean; from?: { variationId: number; factor: number } } = {}) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, stock_from_variation_id, stock_from_factor)
      values (${bid}, ${name}, ${name}, ${unit!.id}, ${opts.from ? false : opts.manageStock ?? true}, ${opts.from?.variationId ?? null}, ${opts.from?.factor ?? 1}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, purchase_price_exc) values (${bid}, ${p!.id}, ${name}, 100, 50) returning id`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  /** Stock in through the engine on a throwaway opening-stock document. */
  const stockIn = async (variationId: number, qty: number, locationId = L1, expiryDate: string | null = null) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${locationId}, 'opening_stock', 'final', now(), ${user.id}) returning id`);
    const [pv] = await tx.execute<{ product_id: number }>(sql`select product_id from variations where id = ${variationId}`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${pv!.product_id}, ${variationId}, ${qty}) returning id`);
    await receiveStock(tx, { businessId: bid, locationId, variationId, productId: Number(pv!.product_id), createdBy: user.id, type: "opening", qty, unitCost: 50, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), batch: { expiryDate } });
  };
  const level = async (variationId: number, locationId = L1) => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${variationId} and location_id = ${locationId}`))[0]?.q ?? 0);
  const hasLevel = async (variationId: number) => Number((await tx.execute<{ n: number }>(sql`select count(*)::int n from stock_levels where variation_id = ${variationId}`))[0]!.n) > 0;
  const expectBalanced = async (...variationIds: number[]) =>
    expect(await stockDrift(tx, bid, variationIds.flatMap((variationId) => [{ variationId, locationId: L1 }, { variationId, locationId: L2 }]))).toEqual([]);
  const contact = async (kind: "customer" | "supplier") => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, ${kind}, ${"T-" + kind}, ${"9" + Math.floor(1e8 + Math.random() * 8e8)}) returning id`))[0]!.id);
  return { bid, L1, L2, session, product, stockIn, level, hasLevel, expectBalanced, contact };
}

/** ActionResult → data, or fail the test with the action's error. */
function ok<T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(`action failed: ${r.error.message}`);
  return r.data;
}

run("stock through the services", () => {
  it("cut to order: a sale draws factor × qty from the raw product; cancel puts it back", { timeout: 30000 }, async () => {
    await inRollback(async (tx, f) => {
      const raw = await f.product("T-raw");
      const cut = await f.product("T-cut", { from: { variationId: raw.variationId, factor: 1.25 } });
      await f.stockIn(raw.variationId, 10);
      const customer = await f.contact("customer");
      const sale = await saveSaleTx(tx, f.session, saleSchema.parse({
        status: "final", subType: "invoice", contactId: customer, locationId: f.L1, docDate: null,
        lines: [{ variationId: cut.variationId, quantity: 2, unitPrice: 100, priceMode: "inclusive" }], payments: [],
      }));
      expect(await f.level(raw.variationId)).toBe(7.5); // 2 × 1.25
      expect(await f.hasLevel(cut.variationId)).toBe(false); // the cut product holds no stock of its own
      await f.expectBalanced(raw.variationId);
      await cancelSaleTx(tx, f.session, sale.id, null, "refund");
      expect(await f.level(raw.variationId)).toBe(10);
      await f.expectBalanced(raw.variationId);
    });
  });

  it("a sale is blocked when only expired stock is left, even with overselling on", { timeout: 30000 }, async () => {
    await inRollback(async (tx, f) => {
      const raw = await f.product("T-exp");
      const cut = await f.product("T-exp-cut", { from: { variationId: raw.variationId, factor: 1 } });
      await f.stockIn(raw.variationId, 5, f.L1, "2020-01-01");
      const customer = await f.contact("customer");
      const bill = (variationId: number, quantity: number) => saveSaleTx(tx, f.session, saleSchema.parse({
        status: "final", subType: "invoice", contactId: customer, locationId: f.L1, docDate: null,
        lines: [{ variationId, quantity, unitPrice: 100, priceMode: "inclusive" }], payments: [],
      }));
      await expect(tx.transaction(() => bill(raw.variationId, 1))).rejects.toThrow(/expired/);
      await expect(tx.transaction(() => bill(cut.variationId, 1))).rejects.toThrow(/expired/); // cut to order from it too

      // fresh stock sells first; only the part that would dip into expired stock is refused
      await f.stockIn(raw.variationId, 2);
      await bill(raw.variationId, 2);
      await expect(tx.transaction(() => bill(raw.variationId, 1))).rejects.toThrow(/expired/);
      await f.expectBalanced(raw.variationId);

      // with no batches at all, overselling still works
      const other = await f.product("T-exp-none");
      await bill(other.variationId, 3);
      expect(await f.level(other.variationId)).toBe(-3);
      await f.expectBalanced(other.variationId);
    });
  });

  it("manufacturing: produce from a raw and a cut-to-order input, then cancel", { timeout: 30000 }, async () => {
    await inRollback(async (tx, f) => {
      const raw = await f.product("T-mf-raw");
      const cut = await f.product("T-mf-cut", { from: { variationId: raw.variationId, factor: 2 } });
      const spice = await f.product("T-mf-spice");
      const out = await f.product("T-mf-out");
      await f.stockIn(raw.variationId, 20);
      await f.stockIn(spice.variationId, 5);
      const prod = ok(await saveProduction({
        status: "final", locationId: f.L1, docDate: today,
        outputs: [{ productId: out.productId, variationId: out.variationId, expectedQty: 4, quantity: 4 }],
        ingredients: [
          { productId: cut.productId, variationId: cut.variationId, quantity: 3 }, // 3 × 2 = 6 of the raw
          { productId: spice.productId, variationId: spice.variationId, quantity: 1 },
        ],
      }));
      expect(await f.level(raw.variationId)).toBe(14);
      expect(await f.level(spice.variationId)).toBe(4);
      expect(await f.level(out.variationId)).toBe(4);
      await f.expectBalanced(raw.variationId, spice.variationId, out.variationId);

      ok(await cancelProduction({ id: prod.id }));
      expect(await f.level(raw.variationId)).toBe(20);
      expect(await f.level(spice.variationId)).toBe(5);
      expect(await f.level(out.variationId)).toBe(0);
      await f.expectBalanced(raw.variationId, spice.variationId, out.variationId);
    });
  });

  it("transfers: partial receipt leaves the shortfall out; an in-transit transfer cancels cleanly", { timeout: 30000 }, async () => {
    await inRollback(async (tx, f) => {
      const p = await f.product("T-tr");
      await f.stockIn(p.variationId, 10);
      const tr = ok(await createTransfer({ fromLocationId: f.L1, toLocationId: f.L2, docDate: today, send: true, lines: [{ variationId: p.variationId, quantity: 6, layerId: null }] }));
      expect(await f.level(p.variationId, f.L1)).toBe(4);
      await f.expectBalanced(p.variationId);
      const [line] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${tr.id}`);
      ok(await receiveTransfer({ id: tr.id, lines: [{ lineId: Number(line!.id), quantity: 4, reason: "short" }] }));
      expect(await f.level(p.variationId, f.L2)).toBe(4);
      expect(await f.level(p.variationId, f.L1)).toBe(4); // the 2 missing stay out (a discrepancy)
      await f.expectBalanced(p.variationId);
      expect((await cancelTransfer({ id: tr.id })).ok).toBe(false); // received transfers can't be cancelled

      const tr2 = ok(await createTransfer({ fromLocationId: f.L1, toLocationId: f.L2, docDate: today, send: true, lines: [{ variationId: p.variationId, quantity: 3, layerId: null }] }));
      expect(await f.level(p.variationId, f.L1)).toBe(1);
      ok(await cancelTransfer({ id: tr2.id }));
      expect(await f.level(p.variationId, f.L1)).toBe(4);
      await f.expectBalanced(p.variationId);
    });
  });

  it("purchases: two partial receipts, revert, and revert blocked once a batch is used", { timeout: 30000 }, async () => {
    await inRollback(async (tx, f) => {
      const p = await f.product("T-pur");
      const supplier = await f.contact("supplier");
      const pur = ok(await createPurchase({ contactId: supplier, locationId: f.L1, docDate: today, lines: [{ variationId: p.variationId, quantity: 10, unitPrice: 50 }] }));
      const [line] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${pur.id}`);
      const receive = (quantity: number) => receivePurchase({ id: pur.id, receivedAt: today, lines: [{ lineId: Number(line!.id), quantity }] });
      // the bill follows what came in (review H1): [line qty, ordered, grand total]
      const billed = async () => { const [r] = await tx.execute<{ q: string; o: string; g: string }>(sql`
        select dl.quantity::float::text q, dl.quantity_ordered::float::text o, d.grand_total::float::text g from documents d join document_lines dl on dl.document_id = d.id where d.id = ${pur.id}`); return [r!.q, r!.o, r!.g]; };
      expect(await billed()).toEqual(["10", "10", "500"]);
      expect(ok(await receive(4)).status).toBe("partially_received");
      expect(await f.level(p.variationId)).toBe(4);
      expect(await billed()).toEqual(["4", "10", "200"]);
      await f.expectBalanced(p.variationId);
      expect(ok(await receive(6)).status).toBe("received");
      expect(await f.level(p.variationId)).toBe(10);
      expect(await billed()).toEqual(["10", "10", "500"]);
      await f.expectBalanced(p.variationId);

      ok(await changePurchaseStatus({ id: pur.id, to: "ordered" })); // undo both receipts
      expect(await f.level(p.variationId)).toBe(0);
      expect(await billed()).toEqual(["10", "10", "500"]);
      await f.expectBalanced(p.variationId);

      // 12 arrive for 10 ordered: the supplier is owed for 12; reverting puts the order back
      expect(ok(await receive(12)).status).toBe("received");
      expect(await billed()).toEqual(["12", "10", "600"]);
      ok(await changePurchaseStatus({ id: pur.id, to: "ordered" }));
      expect(await billed()).toEqual(["10", "10", "500"]);

      // receive again, sell one, and the revert is refused (a batch is partly used)
      ok(await receive(10));
      const customer = await f.contact("customer");
      await saveSaleTx(tx, f.session, saleSchema.parse({ status: "final", subType: "invoice", contactId: customer, locationId: f.L1, docDate: null, lines: [{ variationId: p.variationId, quantity: 1, unitPrice: 100, priceMode: "inclusive" }], payments: [] }));
      const r = await changePurchaseStatus({ id: pur.id, to: "ordered" });
      expect(r.ok ? "" : r.error.message).toMatch(/partly used/);
      expect(await f.level(p.variationId)).toBe(9);
      await f.expectBalanced(p.variationId);
    });
  });

  it("purchases: a bill discount lowers the batch cost (review H10)", { timeout: 30000 }, async () => {
    await inRollback(async (tx, f) => {
      const p = await f.product("T-pur-disc");
      const supplier = await f.contact("supplier");
      // 10 × 50 with 50 off the bill: the goods cost 45 each
      const pur = ok(await createPurchase({ contactId: supplier, locationId: f.L1, docDate: today, discountType: "fixed", discountValue: 50, lines: [{ variationId: p.variationId, quantity: 10, unitPrice: 50 }] }));
      const [line] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${pur.id}`);
      ok(await receivePurchase({ id: pur.id, receivedAt: today, lines: [{ lineId: Number(line!.id), quantity: 4 }] }));
      const cost = async () => (await tx.execute<{ c: string }>(sql`select unit_cost::float::text c from stock_layers where variation_id = ${p.variationId} order by id`)).map((r) => r.c);
      expect(await cost()).toEqual(["45"]);
      // part-received: billed 4 × 50 less its share of the discount (20)
      const [d] = await tx.execute<{ g: string; disc: string }>(sql`select grand_total::float::text g, discount_amount::float::text disc from documents where id = ${pur.id}`);
      expect([d!.g, d!.disc]).toEqual(["180", "20"]);
      ok(await receivePurchase({ id: pur.id, receivedAt: today, lines: [{ lineId: Number(line!.id), quantity: 6 }] }));
      expect(await cost()).toEqual(["45", "45"]);
      const [d2] = await tx.execute<{ g: string }>(sql`select grand_total::float::text g from documents where id = ${pur.id}`);
      expect(d2!.g).toBe("450");
      await f.expectBalanced(p.variationId);
    });
  });

  it("purchases: paying a supplier needs payment.pay_supplier too (review H4)", { timeout: 30000 }, async () => {
    await inRollback(async (tx, f) => {
      const p = await f.product("T-pur-pay");
      const supplier = await f.contact("supplier");
      const pur = ok(await createPurchase({ contactId: supplier, locationId: f.L1, docDate: today, lines: [{ variationId: p.variationId, quantity: 2, unitPrice: 50 }] }));
      const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${f.bid} and kind = 'cash' limit 1`);
      const pay = () => addPurchasePayment({ id: pur.id, amount: 40, paymentMethodId: Number(cash!.id), accountId: null, referenceNo: null, paidAt: today, note: null });
      const keeper = f.session.permissions; f.session.permissions = new Set([...keeper].filter((k) => k !== "payment.pay_supplier"));
      const r = await pay();
      expect(r.ok ? "" : r.error.message).toMatch(/not allowed to pay suppliers/);
      f.session.permissions = keeper;
      ok(await pay());
    });
  });

  it("refunds: the user's cap holds unless they may override it (review H6)", () => {
    const s = (cap: string | null, override = false) => ({ user: { maxRefundAmount: cap }, permissions: new Set(override ? ["payment.refund_override"] : []), denied: new Set() }) as unknown as Session;
    expect(() => assertRefundCap(s(null), 1e6)).not.toThrow();
    expect(() => assertRefundCap(s("500"), 500)).not.toThrow();
    expect(() => assertRefundCap(s("500"), 500.5)).toThrow(/at most 500.00/);
    expect(() => assertRefundCap(s("500", true), 5000)).not.toThrow();
  });

  it("manufacturing: a production cost recorded as an expense is marked capitalised (review H9)", { timeout: 30000 }, async () => {
    await inRollback(async (tx, f) => {
      const raw = await f.product("T-cap-raw"); const out = await f.product("T-cap-out");
      await f.stockIn(raw.variationId, 5);
      ok(await saveProduction({ status: "final", locationId: f.L1, docDate: today, productionCost: 30, recordCostExpense: true,
        outputs: [{ productId: out.productId, variationId: out.variationId, expectedQty: 1, quantity: 1 }],
        ingredients: [{ productId: raw.productId, variationId: raw.variationId, quantity: 2 }] }));
      const [e] = await tx.execute<{ amt: string; cap: string | null }>(sql`select grand_total::float::text amt, meta->>'capitalised' cap from documents
        where business_id = ${f.bid} and type = 'expense' and notes like 'Production cost of %' order by id desc limit 1`);
      expect([e!.amt, e!.cap]).toEqual(["30", "true"]);
      // the output carries the cost: 2 × 50 of input + 30
      const [c] = await tx.execute<{ c: string }>(sql`select unit_cost::float::text c from stock_layers where variation_id = ${out.variationId}`);
      expect(c!.c).toBe("130");
    });
  });

  it("products: stock tracking can't be switched off (or pointed elsewhere) while stock is on hand", { timeout: 30000 }, async () => {
    await inRollback(async (tx, f) => {
      const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${f.bid} limit 1`);
      const raw = await f.product("T-prod-raw");
      let variationId: number | null = null;
      const input = (over: Record<string, unknown>) => ({ name: "T-prod", unitId: Number(unit!.id), manageStock: true, variations: [{ id: variationId, purchasePriceExc: 50, sellPriceInc: 100 }], ...over });
      const { id } = ok(await createProduct(input({})));
      variationId = Number((await tx.execute<{ id: number }>(sql`select id from variations where product_id = ${id}`))[0]!.id);
      await f.stockIn(variationId, 3);

      const off = await updateProduct(id, input({ manageStock: false }));
      expect(off.ok ? "" : off.error.message).toMatch(/Still in stock: 3 at/);
      const cut = await updateProduct(id, input({ stockFromVariationId: raw.variationId }));
      expect(cut.ok ? "" : JSON.stringify(cut.error)).toMatch(/stockFromVariationId/);

      // brought to zero → allowed (the refused updates rolled back to their savepoint)
      const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${f.bid}, ${f.L1}, 'stock_adjustment', 'final', now(), ${f.session.user.id}) returning id`);
      const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${id}, ${variationId}, 3) returning id`);
      await issueStock(tx, { businessId: f.bid, locationId: f.L1, variationId, productId: id, createdBy: f.session.user.id, type: "adjustment_out", qty: 3, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date() });
      ok(await updateProduct(id, input({ manageStock: false })));
    });
  });
});
