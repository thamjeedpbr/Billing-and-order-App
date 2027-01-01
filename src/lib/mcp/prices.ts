import "server-only";
import Decimal from "decimal.js";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { can, type Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { getDb } from "@/lib/db/client";
import { listPriceRows, priceChangeSchema, priceGroupsOf, type PriceRow } from "@/lib/services/price-update";
import { savePriceChangesAction } from "@/app/(app)/inventory/prices/actions";

/**
 * docs/26 — many prices at once for an assistant: a list of new prices, or a rule ("+5% on Chargers, round to 10").
 * A rule is only ever worked out here, into exact new prices the user sees in the review form; what is saved is that
 * list, through the Price update screen's own action. So a rule can't be applied twice by a retry.
 */
export const RULE_MAX = 500;

const id = z.coerce.number().int().positive();
export const priceRuleSchema = z.object({
  search: z.string().trim().max(100).optional().describe("Only products whose name, SKU or barcode has this"),
  category_id: id.optional(), brand_id: id.optional(),
  percent: z.coerce.number().min(-99).max(1000).optional().describe("5 = up 5%, -10 = down 10%"),
  amount: z.coerce.number().min(-1e9).max(1e9).optional().describe("Add this much (minus lowers); instead of percent"),
  price: z.enum(["sell", "purchase", "group"]).default("sell"),
  price_group_id: id.optional().describe("With price group: which price group"),
  round_to: z.coerce.number().positive().max(1e6).optional().describe("Round to the nearest 1, 5, 10, 0.5 …; default 2 decimals"),
}).refine((r) => (r.percent == null) !== (r.amount == null), { message: "Give percent or amount (one of them)", path: ["percent"] })
  .refine((r) => r.price !== "group" || r.price_group_id != null, { message: "Say which price group", path: ["price_group_id"] });
export type PriceRule = z.output<typeof priceRuleSchema>;

export const updatePricesSchema = z.object({ changes: z.array(priceChangeSchema).min(1).max(RULE_MAX).optional(), rule: priceRuleSchema.optional() })
  .refine((v) => !!v.changes !== !!v.rule, { message: "Give changes or a rule (one of them)", path: ["changes"] });

/** One price moved by a rule, never below 0. */
export function ruled(old: string, r: Pick<PriceRule, "percent" | "amount" | "round_to">): string {
  const was = new Decimal(old);
  let now = r.percent != null ? was.mul(new Decimal(100).plus(r.percent)).div(100) : was.plus(r.amount ?? 0);
  now = r.round_to ? now.div(r.round_to).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).mul(r.round_to) : now.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return Decimal.max(now, 0).toString();
}

export async function ruleChanges(s: Session, raw: PriceRule) {
  const r = priceRuleSchema.parse(raw);
  if (r.price === "purchase" && !can(s, "product.view_purchase_price")) throw new AppError("Your role can't see or change purchase prices (product.view_purchase_price)");
  const db = (await getDb()) as never;
  if (r.price === "group" && !(await priceGroupsOf(db, s.business!.id)).some((g) => g.id === r.price_group_id)) throw new AppError("No such price group. prices.list shows them.");
  const rows: PriceRow[] = [];
  for (let page = 1; ; page++) {
    const p = await listPriceRows(db, s, { search: r.search, categoryId: r.category_id, brandId: r.brand_id, page, pageSize: 200 });
    if (p.total > RULE_MAX) throw new AppError(`That covers ${p.total} prices; at most ${RULE_MAX} fit in one go. Narrow it with a category, brand or search, or use Inventory › Price update in the app.`);
    rows.push(...p.rows);
    if (!p.rows.length || rows.length >= p.total) break;
  }
  const changes = rows.flatMap((x) => {
    const gid = String(r.price_group_id), old = r.price === "sell" ? x.sellPriceInc : r.price === "purchase" ? x.purchasePriceExc : x.prices[gid];
    if (!old || new Decimal(old).isZero()) return []; // nothing to raise or lower
    const now = ruled(old, r);
    if (new Decimal(now).eq(old)) return [];
    return [{ variationId: x.variationId, ...(r.price === "sell" ? { sellPriceInc: now } : r.price === "purchase" ? { purchasePriceExc: now } : { prices: { [gid]: now } }) }];
  });
  if (!changes.length) throw new AppError("No product price would change with that rule. Check the category, brand or search.");
  return changes;
}

/** The prices these changes replace, in the same shape (for "now → new"). */
export async function currentPrices(s: Session, input: Record<string, unknown>) {
  const changes = (Array.isArray(input.changes) ? input.changes : []) as Array<{ variationId?: unknown }>;
  const ids = [...new Set(changes.map((c) => Number(c?.variationId)).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!ids.length) return null;
  const db = await getDb();
  const rows = await db.execute<{ id: number; sell: string; pur: string; prices: Record<string, string> | null }>(sql`
    select v.id, v.sell_price_inc::text as sell, v.purchase_price_exc::text as pur,
      (select json_object_agg(vp.price_group_id::text, (case when vp.price_type = 'percentage' then round(v.sell_price_inc * (100 - vp.value) / 100, 2) else vp.value end)::text)
        from variation_prices vp where vp.variation_id = v.id) as prices
    from variations v join products p on p.id = v.product_id where p.business_id = ${s.business!.id} and v.id in ${ids}`);
  const by = new Map(rows.map((r) => [Number(r.id), r])), purchase = can(s, "product.view_purchase_price");
  return { changes: changes.map((c) => { const r = by.get(Number(c?.variationId)); return r ? { sellPriceInc: r.sell, ...(purchase ? { purchasePriceExc: r.pur } : {}), prices: r.prices ?? {} } : {}; }) };
}

export async function updatePrices(_s: Session, input: Record<string, unknown>) {
  return savePriceChangesAction({ changes: input.changes } as never);
}

/** The grid's schema takes prices as text; an assistant sends numbers. */
export function priceText(input: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(input.changes)) return input;
  const text = (v: unknown) => (typeof v === "number" ? String(v) : v);
  return { ...input, changes: input.changes.map((c) => { if (!c || typeof c !== "object") return c; const x = c as Record<string, unknown>;
    return { ...x, ...("sellPriceInc" in x ? { sellPriceInc: text(x.sellPriceInc) } : {}), ...("purchasePriceExc" in x ? { purchasePriceExc: text(x.purchasePriceExc) } : {}),
      ...(x.prices && typeof x.prices === "object" ? { prices: Object.fromEntries(Object.entries(x.prices).map(([k, v]) => [k, text(v)])) } : {}) }; }) };
}
