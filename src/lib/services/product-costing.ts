import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import { saleNetPerStockUnit } from "@/lib/reports/sql";
import { myLocationsSql } from "@/lib/auth/locations";

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const s2 = (v: Decimal) => v.toDecimalPlaces(2).toString();
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();

export type BatchMaterial = { variationId: number; productId: number; name: string; unit: string; qty: string; perUnit: string; cost: string | null; costPerUnit: string | null };
export type Batch = {
  docId: number; docNo: string | null; date: string; location: string; recipeId: number | null; recipeName: string | null; planId: number | null; planNo: string | null; lot: string | null;
  variation: string; unit: string; made: string; remaining: string;
  unitCost: string | null; totalCost: string | null; materialCost: string | null; productionCost: string | null; share: string;
  materials: BatchMaterial[];
  sold: string; revenue: string | null; cogs: string | null; profit: string | null; margin: number | null;
};

/**
 * Product page › Production (modules/production-planning.md §Product page): every final batch that made this product,
 * newest first, each with what went into ONE unit (its share of every raw material and of the production cost), and
 * what happened to the batch afterwards — sold through the FIFO layer it created, at what price and profit.
 *
 * A batch's cost: the production's output line holds its share of the batch (line_total) — raw materials consumed
 * at their FIFO cost plus the recipe's production cost — split between outputs by cost share. Sales come from
 * stock_layer_allocations on the layer the batch received, so profit is exact per batch, net of returns.
 */
export async function productProductionCosting(session: Session, productId: number) {
  if (!can(session, "manufacturing.production.view_all")) return null;
  const showCost = can(session, "manufacturing.recipe.view_cost");
  const showMoney = showCost && can(session, "report.profit_loss");
  const db = await getDb(); const bid = session.business!.id;

  const recipes = await db.execute<{ id: number; name: string; qty: string; is_primary: boolean; is_default: boolean; unit: string | null }>(sql`
    select r.id, r.name, ro.quantity::text as qty, ro.is_primary, ro.is_default_for_variation as is_default, u.short_name as unit
    from recipe_outputs ro join recipes r on r.id = ro.recipe_id join products p on p.id = ro.product_id left join units u on u.id = p.unit_id
    where r.business_id = ${bid} and ro.product_id = ${productId} and r.is_active and r.deleted_at is null
    order by ro.is_default_for_variation desc, ro.is_primary desc, r.name`);

  const outs = await db.execute<{ doc_id: number; line_id: number; doc_no: string | null; doc_date: string; location: string; meta: Record<string, unknown> | null; grand_total: string;
    variation_id: number; vname: string; unit: string | null; made: string; line_total: string; lot: string | null; remaining: string | null; plan_id: number | null; plan_no: string | null }>(sql`
    select d.id as doc_id, dl.id as line_id, d.doc_no, d.doc_date::text, l.name as location, d.meta, d.grand_total::text, dl.variation_id, v.name as vname, u.short_name as unit,
      (dl.quantity * dl.unit_multiplier)::text as made, dl.line_total::text, dl.lot_number as lot,
      (select sum(sl.qty_remaining) from stock_layers sl where sl.source_line_id = dl.id)::text as remaining,
      pp.id as plan_id, pp.plan_no
    from document_lines dl join documents d on d.id = dl.document_id join locations l on l.id = d.location_id join variations v on v.id = dl.variation_id
      join products p on p.id = dl.product_id left join units u on u.id = p.unit_id
      left join production_plan_links pl on pl.document_id = d.id and pl.kind = 'production' left join production_plans pp on pp.id = pl.plan_id
    where d.business_id = ${bid} and d.type = 'production' and d.status = 'final' and dl.is_output and dl.product_id = ${productId} and dl.quantity > 0
      and ${myLocationsSql(session, "d.location_id")}
    order by d.doc_date desc, d.id desc limit 60`);
  if (!outs.length) return { recipes: recipes.map(rec), batches: [] as Batch[], summary: null, showCost, showMoney };

  const docIds = [...new Set(outs.map((o) => Number(o.doc_id)))], lineIds = outs.map((o) => Number(o.line_id));
  const ings = await db.execute<{ doc_id: number; variation_id: number; product_id: number; pname: string; vname: string; unit: string | null; qty: string; line_total: string }>(sql`
    select dl.document_id as doc_id, dl.variation_id, dl.product_id, p.name as pname, v.name as vname, u.short_name as unit, (dl.quantity * dl.unit_multiplier)::text as qty, dl.line_total::text
    from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id left join units u on u.id = p.unit_id
    where dl.document_id in (${sql.join(docIds.map((i) => sql`${i}`), sql`, `)}) and not dl.is_output
    order by dl.line_no`);
  // what each batch's layer was sold for: allocation qty net of returns × what the sale line got per stock unit (a cut item's factor and the bill's discount counted)
  const sales = await db.execute<{ line_id: number; sold: string; revenue: string; cogs: string }>(sql`
    select sl.source_line_id as line_id,
      coalesce(sum(a.quantity - a.qty_returned), 0)::text as sold,
      coalesce(sum((a.quantity - a.qty_returned) * ${saleNetPerStockUnit("dl", "d")}), 0)::text as revenue,
      coalesce(sum((a.quantity - a.qty_returned) * a.unit_cost), 0)::text as cogs
    from stock_layers sl join stock_layer_allocations a on a.layer_id = sl.id join document_lines dl on dl.id = a.document_line_id join documents d on d.id = dl.document_id
    where sl.source_line_id in (${sql.join(lineIds.map((i) => sql`${i}`), sql`, `)}) and d.type = 'sale' and d.status = 'final'
    group by sl.source_line_id`);
  const salesBy = new Map(sales.map((r) => [Number(r.line_id), r]));

  const batches: Batch[] = outs.map((o) => {
    const made = D(o.made), total = D(o.line_total), grand = D(o.grand_total);
    const share = grand.gt(0) ? total.div(grand) : new Decimal(1);
    const mine = ings.filter((i) => Number(i.doc_id) === Number(o.doc_id));
    const matCost = mine.reduce((a, i) => a.plus(D(i.line_total)), new Decimal(0)).mul(share);
    const meta = (o.meta ?? {}) as { recipeId?: number; recipeName?: string };
    const sl = salesBy.get(Number(o.line_id));
    const rev = D(sl?.revenue), cogs = D(sl?.cogs);
    return {
      docId: Number(o.doc_id), docNo: o.doc_no, date: o.doc_date, location: o.location, recipeId: meta.recipeId ?? null, recipeName: meta.recipeName ?? null, planId: o.plan_id == null ? null : Number(o.plan_id), planNo: o.plan_no, lot: o.lot,
      variation: o.vname, unit: o.unit ?? "", made: s4(made), remaining: s4(D(o.remaining)),
      unitCost: showCost ? s4(made.gt(0) ? total.div(made) : new Decimal(0)) : null, totalCost: showCost ? s2(total) : null,
      materialCost: showCost ? s2(matCost) : null, productionCost: showCost ? s2(Decimal.max(0, total.minus(matCost))) : null, share: s2(share.mul(100)),
      materials: mine.map((i) => {
        const q = D(i.qty).mul(share), c = D(i.line_total).mul(share);
        return { variationId: Number(i.variation_id), productId: Number(i.product_id), name: i.pname + (i.vname && i.vname !== "DEFAULT" ? ` - ${i.vname}` : ""), unit: i.unit ?? "",
          qty: s4(q), perUnit: s4(made.gt(0) ? q.div(made) : new Decimal(0)), cost: showCost ? s2(c) : null, costPerUnit: showCost ? s4(made.gt(0) ? c.div(made) : new Decimal(0)) : null };
      }),
      sold: s4(D(sl?.sold)), revenue: showMoney ? s2(rev) : null, cogs: showMoney ? s2(cogs) : null, profit: showMoney ? s2(rev.minus(cogs)) : null,
      margin: showMoney && rev.gt(0) ? rev.minus(cogs).div(rev).mul(100).toNumber() : null,
    };
  });

  const sum = (f: (b: Batch) => string | null) => batches.reduce((a, b) => a.plus(D(f(b))), new Decimal(0));
  const made = sum((b) => b.made), cost = sum((b) => b.totalCost), rev = sum((b) => b.revenue), cogs = sum((b) => b.cogs);
  const summary = {
    batches: batches.length, made: s4(made), remaining: s4(sum((b) => b.remaining)), sold: s4(sum((b) => b.sold)),
    avgUnitCost: showCost && made.gt(0) ? s4(cost.div(made)) : null,
    revenue: showMoney ? s2(rev) : null, cogs: showMoney ? s2(cogs) : null, profit: showMoney ? s2(rev.minus(cogs)) : null,
    margin: showMoney && rev.gt(0) ? rev.minus(cogs).div(rev).mul(100).toNumber() : null,
    profitPerUnit: showMoney && sum((b) => b.sold).gt(0) ? s4(rev.minus(cogs).div(sum((b) => b.sold))) : null,
  };
  return { recipes: recipes.map(rec), batches, summary, showCost, showMoney };
}

const rec = (r: { id: number; name: string; qty: string; is_primary: boolean; is_default: boolean; unit: string | null }) =>
  ({ id: Number(r.id), name: r.name, makes: D(r.qty).toString(), unit: r.unit ?? "", byProduct: !r.is_primary, isDefault: !!r.is_default });
