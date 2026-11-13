import { and, eq, isNull, lte, or, gte, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";

/** docs/modules/tax-and-invoice-templates.md Part 1 — rule resolution + inclusive/exclusive math. Pure functions are exported for tests. */
export type SupplyType = "intra_state" | "inter_state" | "export" | "sez";
export type Rule = { supplyType: string | null; customerType: string | null; locationId: number | null; effectiveFrom: string; effectiveTo: string | null; priority: number; components: Array<{ component: string; rate: number }> };
export type TaxBreakup = { taxableExc: string; taxTotal: string; priceInc: string; components: Array<{ component: string; rate: number; amount: string }> };

export function supplyTypeFor(opts: { locationStateCode?: string | null; placeOfSupplyStateCode?: string | null; contactGstType?: string | null }): SupplyType {
  if (opts.contactGstType === "export") return "export";
  if (opts.contactGstType === "sez") return "sez";
  if (!opts.locationStateCode || !opts.placeOfSupplyStateCode) return "intra_state";
  return opts.locationStateCode === opts.placeOfSupplyStateCode ? "intra_state" : "inter_state";
}

/** Pick the best rule: all conditions null-or-match, within dates; highest priority, then most specific. */
export function pickRule(rules: Rule[], ctx: { supplyType: SupplyType; customerType: "registered" | "unregistered"; locationId: number | null; date: string }): Rule | null {
  const st = ctx.supplyType === "sez" ? ["sez", "export"] : [ctx.supplyType];
  const ok = rules.filter((r) =>
    (r.supplyType === null || st.includes(r.supplyType)) &&
    (r.customerType === null || r.customerType === ctx.customerType) &&
    (r.locationId === null || r.locationId === ctx.locationId) &&
    r.effectiveFrom <= ctx.date && (r.effectiveTo === null || r.effectiveTo >= ctx.date));
  if (!ok.length) return null;
  const specificity = (r: Rule) => (r.locationId !== null ? 4 : 0) + (r.customerType !== null ? 2 : 0) + (r.supplyType !== null ? 1 : 0);
  return ok.sort((a, b) => b.priority - a.priority || specificity(b) - specificity(a))[0]!;
}

/** Split a unit price into taxable + component amounts. Amounts rounded to 4 dp; totals to 2 dp happen at document level. */
export function breakup(price: string | number, mode: "inclusive" | "exclusive", components: Array<{ component: string; rate: number }>): TaxBreakup {
  const p = new Decimal(price);
  const totalRate = components.reduce((a, c) => a.plus(c.rate), new Decimal(0));
  const taxable = mode === "inclusive" ? p.div(totalRate.div(100).plus(1)) : p;
  const comps = components.map((c) => ({ component: c.component, rate: c.rate, amount: taxable.mul(c.rate).div(100).toDecimalPlaces(4).toString() }));
  const taxTotal = comps.reduce((a, c) => a.plus(c.amount), new Decimal(0));
  return { taxableExc: taxable.toDecimalPlaces(4).toString(), taxTotal: taxTotal.toDecimalPlaces(4).toString(), priceInc: taxable.plus(taxTotal).toDecimalPlaces(4).toString(), components: comps };
}

/**
 * GST margin scheme (CGST rule 32(5), modules/used-devices.md §Tax) for one unit of a second-hand good: only
 * max(0, price − purchase price) is taxed. `price` follows the line's mode — inclusive: the margin includes the tax and
 * the customer pays `price`; exclusive: the tax is added on the margin. `taxableExc` / `priceInc` keep the line meaning
 * (price without tax / with tax); `taxable` is the value the tax was charged on.
 */
export function marginBreakup(price: string | number, buyPrice: string | number, mode: "inclusive" | "exclusive", components: Array<{ component: string; rate: number }>): TaxBreakup & { margin: string; taxable: string } {
  const p = new Decimal(price);
  const margin = Decimal.max(p.minus(buyPrice), 0);
  const m = breakup(margin.toString(), mode, components);
  const tax = new Decimal(m.taxTotal);
  const exc = mode === "inclusive" ? p.minus(tax) : p;
  return { taxableExc: exc.toDecimalPlaces(4).toString(), taxTotal: m.taxTotal, priceInc: exc.plus(tax).toDecimalPlaces(4).toString(), components: m.components, margin: margin.toDecimalPlaces(4).toString(), taxable: m.taxableExc };
}

export async function rulesForCategory(db: Db, businessId: number, taxCategoryId: number): Promise<Rule[]> {
  const rows = await db.select().from(s.taxRules).where(and(eq(s.taxRules.businessId, businessId), eq(s.taxRules.taxCategoryId, taxCategoryId), eq(s.taxRules.isActive, true)));
  return rows.map((r) => ({ supplyType: r.supplyType, customerType: r.customerType, locationId: r.locationId, effectiveFrom: String(r.effectiveFrom), effectiveTo: r.effectiveTo ? String(r.effectiveTo) : null, priority: r.priority, components: r.components }));
}

/**
 * Full resolution for one line. The category must be this business's (the id comes from the client) — an unknown one throws.
 * A category with no rules is 0 % (exempt); when rules exist but none matches the context, the category's first rule is
 * used rather than silently dropping to 0 %.
 */
export async function resolveLineTax(db: Db, args: { businessId: number; taxCategoryId: number | null; price: string | number; taxMode: "inclusive" | "exclusive"; supplyType: SupplyType; customerType: "registered" | "unregistered"; locationId: number | null; date?: string }): Promise<TaxBreakup & { ruleName?: string }> {
  if (!args.taxCategoryId) return breakup(args.price, args.taxMode, []);
  const [cat] = await db.select({ id: s.taxCategories.id }).from(s.taxCategories).where(and(eq(s.taxCategories.id, args.taxCategoryId), eq(s.taxCategories.businessId, args.businessId)));
  if (!cat) throw new AppError("Unknown tax category on a line");
  const rules = await rulesForCategory(db, args.businessId, args.taxCategoryId);
  const rule = pickRule(rules, { supplyType: args.supplyType, customerType: args.customerType, locationId: args.locationId, date: args.date ?? new Date().toISOString().slice(0, 10) });
  if (!rule) {
    if (rules.length) return breakup(args.price, args.taxMode, rules[0]!.components);
    return breakup(args.price, args.taxMode, []);
  }
  return breakup(args.price, args.taxMode, rule.components);
}
// silence unused imports in some TS configs
void isNull; void lte; void or; void gte; void sql;
