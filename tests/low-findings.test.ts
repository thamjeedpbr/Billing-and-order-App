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
import { issueStock, receiveStock, type Tx } from "../src/lib/services/stock";
import { computeTotals, taxDiscountFactor, type ComputedLine } from "../src/lib/services/documents";
import { createJournalTx, journalSchema } from "../src/lib/services/journal-post";
import { postPayments } from "../src/lib/services/sale-post";
import { moneyAmount } from "../src/lib/money-input";

/**
 * Review L2 (tax to the cent), L4 (amounts keyed in to the cent), L5 (journals settle tax, never touch Sales / Purchase),
 * L6 (a backdated voucher is numbered in its own year), L7 (change from the recorded amount), L8 (negative stock costed
 * at this branch's last price). Database cases are rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx as unknown as Tx); await expectContactBooks(tx);
    throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const u = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (x, { eq }) => eq(x.id, Number(u.id)) }))!;
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const [acct] = await tx.execute<{ id: number }>(sql`insert into payment_accounts (business_id, name) values (${bid}, ${"T-till " + Math.random()}) returning id::int`);
  const L = Number(loc!.id);
  const tz = business.timeZone ?? "Asia/Kolkata";
  const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, timeZone: tz, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  return { bid, L, session, today, tz, fyStart: business.fyStartMonth ?? 4, cash: Number(cash!.id), account: Number(acct!.id), user: Number(u.id) };
}

const line = (exc: number, rate: number, qty = 1): ComputedLine => {
  const tax = new Decimal(exc).mul(rate).div(100);
  const half = tax.div(2).toDecimalPlaces(4).toString();
  return { lineNo: 1, variationId: 1, description: null, note: null, unitId: null, quantity: String(qty), unitPriceBeforeDiscount: String(exc), lineDiscountType: null, lineDiscountValue: "0",
    unitPriceExc: String(exc), taxCategoryId: null, taxRate: String(rate), unitTax: tax.toString(),
    taxBreakup: [{ component: "CGST", rate: rate / 2, amount: new Decimal(half).mul(qty).toString() }, { component: "SGST", rate: rate / 2, amount: new Decimal(half).mul(qty).toString() }],
    unitPriceInc: new Decimal(exc).plus(tax).toString(), lineTotal: new Decimal(exc).plus(tax).mul(qty).toString(), lineTax: tax.mul(qty).toString(), lineExc: String(exc * qty),
    lotNumber: null, mfgDate: null, expiryDate: null, sellPriceInc: null } as ComputedLine;
};

describe("low findings (pure)", () => {
  it("L2: a bill's tax is whole cents per component and adds up to tax_amount", () => {
    // 3 × 33.3333 at 18 % → 5.99999… per line: the old 4-dp tax would be 17.9999
    const t = computeTotals([line(33.3333, 18), line(33.3333, 18), line(33.3333, 18)], { discountType: "fixed", discountValue: 10 });
    for (const c of t.taxBreakup) expect(new Decimal(c.amount).decimalPlaces()).toBeLessThanOrEqual(2);
    expect(new Decimal(t.taxAmount).decimalPlaces()).toBeLessThanOrEqual(2);
    expect(t.taxBreakup.reduce((a, c) => a.plus(c.amount), new Decimal(0)).toString()).toBe(new Decimal(t.taxAmount).toString());
    // no bill discount: rounding is not mistaken for one when a return reads the bill back
    const plain = computeTotals([line(33.3333, 18, 3)], {});
    expect(taxDiscountFactor(plain, [{ quantity: 3, unitTax: line(33.3333, 18).unitTax }]).toString()).toBe("1");
  });

  it("L4: amounts keyed in are taken to the cent; one that rounds to nothing is refused", () => {
    expect(moneyAmount().parse("10.005")).toBe(10.01);
    expect(moneyAmount().parse(99.994)).toBe(99.99);
    expect(moneyAmount("Enter it").safeParse("0.001").success).toBe(false);
  });
});

run("low findings", () => {
  it("L5: a journal can't touch Sales / Purchase, an unknown tax ledger, or create tax", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${f.bid}, 'customer', 'T-jv', '9000077777') returning id`);
      const jv = (drKey: string, crKey: string) => createJournalTx(tx, f.session, journalSchema.parse({ date: f.today, locationId: f.L, narration: null, rows: [{ drKey, crKey, amount: 50, narration: null }] }));
      const cust = `contact:${c!.id}:c`;
      await expect(jv(cust, "sys:sales")).rejects.toThrow(/Sales can't be used in a journal/);
      await expect(jv("sys:purchase_return", cust)).rejects.toThrow(/can't be used in a journal/);
      await expect(jv("tax:out:Tax", "tax:in:MADEUP")).rejects.toThrow(/Unknown tax ledger "MADEUP"/);
      await expect(jv("tax:in:Tax", cust)).rejects.toThrow(/input tax can only be credited/);
      await expect(jv(cust, "tax:out:Tax")).rejects.toThrow(/output tax can only be debited/);
      // set-off: output tax debited against input tax credited is what a journal is for
      const ok = await jv("tax:out:Tax", "tax:in:Tax");
      expect(ok.docNo).toBeTruthy();
    });
  });

  it("L6: a journal dated in an earlier year takes that year's number and leaves this year's counter alone", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      await tx.execute(sql`delete from number_sequences where business_id = ${f.bid} and doc_type = 'journal'`);
      await tx.execute(sql`insert into number_sequences (business_id, location_id, doc_type, name, prefix, pattern, seq_padding, next_number, reset_period, is_default)
        values (${f.bid}, null, 'journal', 'T-JV', 'JV', '{prefix}/{yyyy}/{seq}', 3, 1, 'yearly', true)`);
      const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${f.bid}, 'customer', 'T-jv6', '9000066666') returning id`);
      const [ledger] = await tx.execute<{ id: number }>(sql`insert into ledgers (business_id, name, group_key) values (${f.bid}, ${"T-cap " + Math.random()}, 'capital') returning id`);
      const jv = (date: string) => createJournalTx(tx, f.session, journalSchema.parse({ date, locationId: f.L, narration: null, rows: [{ drKey: `contact:${c!.id}:c`, crKey: `ledger:${ledger!.id}`, amount: 10, narration: null }] }));
      const year = Number(f.today.slice(0, 4));
      const now1 = await jv(f.today);
      const back1 = await jv(`${year - 1}-06-15`);
      const back2 = await jv(`${year - 1}-07-01`);
      const now2 = await jv(f.today);
      expect(now1.docNo).toBe(`JV/${year}/001`);
      expect(back1.docNo).toBe(`JV/${year - 1}/001`);
      expect(back2.docNo).toBe(`JV/${year - 1}/002`);
      expect(now2.docNo).toBe(`JV/${year}/002`);
    });
  });

  it("L7: change is worked out from what the bill took, an over-keyed amount included", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${f.bid}, 'customer', 'T-chg', '9000055555') returning id`);
      const C = Number(c!.id);
      const doc = async () => Number((await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, grand_total, created_by)
        values (${"c" + Math.random()}, ${f.bid}, ${f.L}, ${C}, 'sale', 'final', now(), 80, ${f.user}) returning id`))[0]!.id);
      const methods = [{ id: f.cash, kind: "cash", defaultAccountId: f.account }] as never;
      const pay = (d: number, amount: number, tendered: number | null) => postPayments(tx, f.session, d, { locationId: f.L, contactId: C }, [{ paymentMethodId: f.cash, accountId: f.account, amount, referenceNo: null, tendered }], methods, "80", new Date(), null);
      // keyed 100 on an 80 bill, 100 handed over: 80 is taken, 20 goes back (it used to say 0)
      expect((await pay(await doc(), 100, 100)).change).toBe("20.00");
      // keyed 80, 100 tendered: 20 back as before
      expect((await pay(await doc(), 80, 100)).change).toBe("20.00");
      // keyed 100 with no tendered figure: still 20 back
      expect((await pay(await doc(), 100, null)).change).toBe("20.00");
    });
  });

  it("L8: stock sold past zero is costed at this branch's last receipt, not another branch's", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [loc2] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name) values (${f.bid}, ${"T" + Math.floor(Math.random() * 1e6)}, 'T-branch') returning id`);
      const L2 = Number(loc2!.id);
      const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${f.bid} limit 1`);
      const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id) values (${f.bid}, 'T-neg', 'T-NEG', ${unit!.id}) returning id`);
      const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${f.bid}, ${p!.id}, 'T-NEG') returning id`);
      const P = Number(p!.id), V = Number(v!.id);
      const mk = async (L: number, type: string) => {
        const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"n" + Math.random()}, ${f.bid}, ${L}, ${type}, 'final', now(), ${f.user}) returning id`);
        const [ln] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${P}, ${V}, 1) returning id`);
        return { businessId: f.bid, locationId: L, variationId: V, productId: P, createdBy: f.user, documentId: Number(d!.id), documentLineId: Number(ln!.id) };
      };
      // this branch bought at 10 yesterday; the other branch bought at 50 an hour ago
      await receiveStock(tx, { ...(await mk(f.L, "opening_stock")), movedAt: new Date(Date.now() - 86400000), receivedAt: new Date(Date.now() - 86400000), type: "opening", qty: 1, unitCost: 10 });
      await receiveStock(tx, { ...(await mk(L2, "opening_stock")), movedAt: new Date(Date.now() - 3600000), receivedAt: new Date(Date.now() - 3600000), type: "opening", qty: 1, unitCost: 50 });
      await issueStock(tx, { ...(await mk(f.L, "sale")), movedAt: new Date(), type: "sale", qty: 3, allowNegative: true });
      const [m] = await tx.execute<{ cost: string }>(sql`select unit_cost::text cost from stock_movements where variation_id = ${V} and location_id = ${f.L} and type = 'sale'`);
      expect(Number(m!.cost)).toBe(10);
    });
  });
});
