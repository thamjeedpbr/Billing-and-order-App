import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { cancelReturnTx, createPurchaseReturnTx, createSaleReturnTx, purchaseReturnSchema, saleReturnSchema } from "../src/lib/services/return-post";
import { billMoney, returnValue } from "../src/lib/return-value";

/**
 * The amounts on the return screens (found 2026-12-11 recording the tutorial videos):
 * 1) a purchase with a debit note showed the return twice — "Still to pay" took it off a paid total that already
 *    counted it (refreshPaid), and "Paid" showed the credit as money;
 * 2) the return forms showed the items' full price where the posted note takes off its share of the bill discount.
 */
describe("return value as the forms show it", () => {
  it("takes off the line's share of the bill discount, rounded to the cent like the server", () => {
    // bill 354 less 10 discount, one 99 item back: 99 × 10 / 354 = 2.7966 → 2.80 off → 96.20
    const r = returnValue({ subtotal: "354", discountAmount: "10" }, [{ qty: "1", unitPriceInc: "99" }, { qty: "", unitPriceInc: "255" }]);
    expect(r.gross.toFixed(2)).toBe("99.00");
    expect(r.billShare.toFixed(2)).toBe("2.80");
    expect(r.value.toFixed(2)).toBe("96.20");
    // no bill discount: the items' value; typed rubbish counts as nothing
    expect(returnValue({ subtotal: "354", discountAmount: "0" }, [{ qty: "2", unitPriceInc: "99" }, { qty: "x", unitPriceInc: "1" }]).value.toFixed(2)).toBe("198.00");
  });

  it("splits a bill's paid total into money and return credit", () => {
    // purchase 1,470 unpaid, a 147 debit note set against it: paid_total 147 is all credit
    expect(billMoney({ grandTotal: "1470", paidTotal: "147" }, [{ grandTotal: "147", meta: { creditApplied: "147.0000" } }]))
      .toEqual({ credited: 147, returnedElsewhere: 0, moneyPaid: 0, due: 1323 });
    // paid in full, then returned and refunded: nothing set against the bill
    expect(billMoney({ grandTotal: "1470", paidTotal: "1470" }, [{ grandTotal: "147", meta: { creditApplied: "0.0000" } }]))
      .toEqual({ credited: 0, returnedElsewhere: 147, moneyPaid: 1470, due: 0 });
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx as unknown as Tx); await expectContactBooks(tx); throw ROLLBACK; })
      .catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const u = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (x, { eq }) => eq(x.id, Number(u.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const L = Number(loc!.id), CASH = Number(cash!.id);
  const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());
  const tag = Math.random().toString(36).slice(2, 8);
  const contact = async (kind: "supplier" | "customer") => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, ${kind}, ${"T-" + kind + " " + tag}, ${"90" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}) returning id::int`))[0]!.id);
  const item = async (manage: boolean) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${"T-ret " + tag}, ${"T-" + tag + Math.random()}, ${Number(unit!.id)}, ${manage}) returning id::int`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${p!.id}, ${"T-" + tag + Math.random()}) returning id::int`);
    return Number(v!.id);
  };
  const lineOf = async (docId: number, n = 1) => Number((await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${docId} order by line_no offset ${n - 1} limit 1`))[0]!.id);
  const doc = async (id: number) => (await tx.execute<{ grand_total: string; paid_total: string; meta: unknown }>(sql`select grand_total, paid_total, meta from documents where id = ${id}`))[0]!;
  /** the purchase page's figures: the bill and its live debit notes, as the page reads them */
  const purchaseMoney = async (id: number) => {
    const rets = await tx.execute<{ grand_total: string; meta: unknown }>(sql`select grand_total, meta from documents where parent_id = ${id} and type = 'purchase_return' and status <> 'cancelled'`);
    const p = await doc(id);
    return billMoney({ grandTotal: p.grand_total, paidTotal: p.paid_total }, rets.map((r) => ({ grandTotal: r.grand_total, meta: r.meta })));
  };
  return { bid, L, CASH, session, today, contact, item, lineOf, doc, purchaseMoney };
}
type F = Awaited<ReturnType<typeof fixture>>;

/** 10 × 147 received = 1,470 (no tax), with `pay` paid; optional bill discount */
async function purchase(tx: Tx, f: F, pay: number, discount = 0) {
  const sup = await f.contact("supplier");
  const v = await f.item(true);
  const bill = await createPurchaseTx(tx, f.session, headerSchema.parse({ contactId: sup, locationId: f.L, docDate: f.today, receiveNow: true, ...(discount ? { discountType: "fixed", discountValue: discount } : {}),
    lines: [{ variationId: v, quantity: 10, unitPrice: 147, priceMode: "exclusive" }] }), { amount: pay, paymentMethodId: pay ? f.CASH : null, accountId: null, referenceNo: null });
  return { id: bill.id, line: await f.lineOf(bill.id) };
}
const sendBack = (tx: Tx, f: F, p: { id: number; line: number }, qty: number, refund = false) =>
  createPurchaseReturnTx(tx, f.session, purchaseReturnSchema.parse({ purchaseId: p.id, docDate: f.today, lines: [{ lineId: p.line, quantity: qty }], refundNow: refund, paymentMethodId: refund ? f.CASH : null }));

run("purchase page: a debit note is taken off once", () => {
  it("unpaid, returned without refund: still to pay 1,323, paid 0, 147 credited", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const p = await purchase(tx, f, 0);
      const dn = await sendBack(tx, f, p, 1);
      expect(Number((await f.doc(dn.id)).grand_total)).toBe(147);
      expect(Number((await f.doc(p.id)).paid_total)).toBe(147); // the credit is in paid_total — why the page must not take it off again
      expect(await f.purchaseMoney(p.id)).toEqual({ credited: 147, returnedElsewhere: 0, moneyPaid: 0, due: 1323 });
      // cancelling the debit note: owed in full again
      await cancelReturnTx(tx, f.session, dn.id, "purchase_return", "test");
      expect(await f.purchaseMoney(p.id)).toEqual({ credited: 0, returnedElsewhere: 0, moneyPaid: 0, due: 1470 });
    });
  });

  it("part paid 500, returned without refund: still to pay 823, paid 500", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const p = await purchase(tx, f, 500);
      await sendBack(tx, f, p, 1);
      expect(await f.purchaseMoney(p.id)).toEqual({ credited: 147, returnedElsewhere: 0, moneyPaid: 500, due: 823 });
    });
  });

  it("paid in full, then returned: refunded now, or kept as supplier credit — nothing to pay either way", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await purchase(tx, f, 1470);
      await sendBack(tx, f, a, 1, true);
      expect(await f.purchaseMoney(a.id)).toEqual({ credited: 0, returnedElsewhere: 147, moneyPaid: 1470, due: 0 });
      const b = await purchase(tx, f, 1470);
      await sendBack(tx, f, b, 1);
      expect(await f.purchaseMoney(b.id)).toEqual({ credited: 0, returnedElsewhere: 147, moneyPaid: 1470, due: 0 });
    });
  });

  it("a purchase discount: the debit note is worth what the return form shows", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const p = await purchase(tx, f, 0, 100); // 1,470 less 100
      const d = (await tx.execute<{ subtotal: string; discount_amount: string; unit_price_inc: string }>(sql`select d.subtotal, d.discount_amount, l.unit_price_inc from documents d join document_lines l on l.document_id = d.id where d.id = ${p.id}`))[0]!;
      const dn = await sendBack(tx, f, p, 1);
      const shown = returnValue({ subtotal: d.subtotal, discountAmount: d.discount_amount }, [{ qty: 1, unitPriceInc: d.unit_price_inc }]);
      expect(shown.value.toFixed(2)).toBe("137.00"); // 147 less 147 × 100 / 1,470
      expect(Number((await f.doc(dn.id)).grand_total).toFixed(2)).toBe(shown.value.toFixed(2));
    });
  });
});

run("sale return form: the refund matches the credit note on a bill with a discount", () => {
  it("bill 354 less 10, one 99 item back: 96.20 shown and posted", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const cust = await f.contact("customer");
      const a = await f.item(false), b = await f.item(false);
      const inv = await saveSaleTx(tx, f.session, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId: cust, locationId: f.L, docDate: null, discountType: "fixed", discountValue: 10,
        lines: [{ variationId: a, quantity: 1, unitPrice: 99, priceMode: "inclusive" }, { variationId: b, quantity: 1, unitPrice: 255, priceMode: "inclusive" }],
        payments: [{ paymentMethodId: f.CASH, accountId: null, amount: 344 }] }));
      const d = (await tx.execute<{ subtotal: string; discount_amount: string }>(sql`select subtotal, discount_amount from documents where id = ${inv.id}`))[0]!;
      expect([Number(d.subtotal), Number(d.discount_amount)]).toEqual([354, 10]);
      const line = await f.lineOf(inv.id);
      const [l] = await tx.execute<{ unit_price_inc: string }>(sql`select unit_price_inc from document_lines where id = ${line}`);
      const shown = returnValue({ subtotal: d.subtotal, discountAmount: d.discount_amount }, [{ qty: "1", unitPriceInc: l!.unit_price_inc }]);
      expect(shown.value.toFixed(2)).toBe("96.20");
      const cn = await createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: inv.id, docDate: f.today, refundNow: true, paymentMethodId: f.CASH, lines: [{ lineId: line, quantity: 1 }] }));
      expect(Number((await f.doc(cn.id)).grand_total).toFixed(2)).toBe("96.20");
      const [refund] = await tx.execute<{ amount: string }>(sql`select p.amount from payments p join payment_allocations pa on pa.payment_id = p.id where pa.document_id = ${cn.id}`);
      expect(Number(refund!.amount).toFixed(2)).toBe("96.20");
    });
  });
});
