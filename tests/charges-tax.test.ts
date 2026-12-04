import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { computeTotals, taxDiscountFactor, type ComputedLine } from "../src/lib/services/documents";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { glSql } from "../src/lib/services/gl";
import { fitBill } from "../src/lib/zatca/fit";
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { countryByCode } from "../src/lib/countries";

/**
 * Review finding C7: in a VAT business, shipping and other charges carry VAT at the principal supply's rate — the
 * books, the VAT return and the ZATCA XML (zatca/fit.ts) all see the same figure. Under GST they stay untaxed.
 */
const vatLine = (inc: number, rate = 15, cat = 1): ComputedLine => {
  const tax = (inc * rate) / (100 + rate);
  return {
    lineNo: 1, variationId: 1, description: null, note: null, unitId: null, quantity: "1", unitPriceBeforeDiscount: String(inc), lineDiscountType: null, lineDiscountValue: "0",
    unitPriceExc: (inc - tax).toFixed(4), taxCategoryId: cat, taxRate: String(rate), unitTax: tax.toFixed(4),
    taxBreakup: rate ? [{ component: "VAT", rate, amount: tax.toFixed(4) }] : [],
    unitPriceInc: String(inc), lineTotal: String(inc), lineTax: tax.toFixed(4), lineExc: (inc - tax).toFixed(4), lotNumber: null, mfgDate: null, expiryDate: null, sellPriceInc: null,
  } as ComputedLine;
};

describe("VAT on charges (computeTotals)", () => {
  it("charges are VAT-inclusive at the principal rate; the grand total does not change", () => {
    const t = computeTotals([vatLine(1150)], { shippingCharges: 115, chargesTaxed: true });
    expect(Number(t.grandTotal)).toBe(1265);
    expect(Number(t.chargesTax)).toBe(15);
    expect(Number(t.chargesTaxRate)).toBe(15);
    expect(Number(t.taxAmount)).toBeCloseTo(165, 4);
    expect(t.taxBreakup).toEqual([expect.objectContaining({ component: "VAT", rate: 15 })]);
    expect(Number(t.taxBreakup[0]!.amount)).toBeCloseTo(165, 4);
    // the ZATCA XML puts the same VAT on the charge
    const fit = fitBill([{ inc: 1150, cat: "S", rate: 15 }], [{ reason: "Shipping", inc: 115 }]);
    expect(fit.charges[0]!.net.toFixed(2)).toBe("100.00");
  });
  it("not taxed under GST (no flag), nor when the principal supply is untaxed", () => {
    expect(Number(computeTotals([vatLine(1150)], { shippingCharges: 115 }).chargesTax)).toBe(0);
    const zeroMain = computeTotals([vatLine(1150), { ...vatLine(2000, 0, 2), lineNo: 2 }], { shippingCharges: 115, chargesTaxed: true });
    expect(Number(zeroMain.chargesTax)).toBe(0);
    expect(Number(zeroMain.taxAmount)).toBeCloseTo(150, 4);
  });
  it("other charges count too, and a bill discount factor ignores the charges' VAT", () => {
    const t = computeTotals([vatLine(1150)], { discountType: "fixed", discountValue: 115, otherCharges: [{ label: "Packing", amount: 23 }], shippingCharges: 0, chargesTaxed: true });
    expect(Number(t.chargesTax)).toBe(3);
    expect(Number(t.taxAmount)).toBeCloseTo(135 + 3, 4); // 150 × 0.9 + 3
    expect(taxDiscountFactor(t, [{ quantity: "1", unitTax: vatLine(1150).unitTax }]).toNumber()).toBeCloseTo(0.9, 4);
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("VAT on charges in the books", () => {
  it("a Saudi bill with shipping: output VAT includes the charge's VAT, Charges Collected is net", { timeout: 30000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`update businesses set country_id = ${countryByCode("SA")!.id}, time_zone = 'Asia/Riyadh', currency_code = 'SAR',
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" } })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'T-chg', 'T-CHG', ${unit!.id}, false, ${vat15!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-CHG', 1150) returning id`);
        const sale = await saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "invoice", locationId: L, shippingCharges: 115,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 1150, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 1265 }] }));
        const [d] = await tx.execute<{ grand_total: string; tax_amount: string; charges_tax: string }>(sql`select grand_total, tax_amount, charges_tax from documents where id = ${sale.id}`);
        expect(Number(d!.grand_total)).toBe(1265);
        expect(Number(d!.charges_tax)).toBe(15);
        expect(Number(d!.tax_amount)).toBeCloseTo(165, 2);
        const gl = await tx.execute<{ key: string; amt: string }>(sql`select g.key, sum(g.amt)::text amt from ${glSql(bid)} g where g.src = 'doc' and g.src_id = ${sale.id} group by 1`);
        const by = Object.fromEntries(gl.map((r) => [r.key.startsWith("tax:out:") ? "tax" : r.key, new Decimal(r.amt).toNumber()]));
        expect(by["tax"]).toBeCloseTo(-165, 2);
        expect(by["sys:charges_collected"]).toBeCloseTo(-100, 2);
        expect(by["sys:sales"]).toBeCloseTo(-1000, 2);
        expect(gl.reduce((a, r) => a.plus(r.amt), new Decimal(0)).toNumber()).toBeCloseTo(0, 4);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
