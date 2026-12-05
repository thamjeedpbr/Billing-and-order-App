import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import type { CalcRecipe, CalcResult, CalcStep } from "./planning-calc";

/**
 * modules/production-planning.md — the reads behind a plan (recipes, stock, holds, purchase orders, costs) and the
 * progress sync called from the production service. Nothing here writes stock.
 */

type Exec = Pick<Db, "execute">;
const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
export const label = (name: string, variation: string | null | undefined) => name + (variation && variation !== "DEFAULT" ? ` - ${variation}` : "");

/**
 * What a plan stores on Approve. Desktop / tablet sync (docs/18) keeps integer ids local to each database and sends
 * rows by `uid`, so nothing inside this JSON may depend on one database's ids: step keys are global (`t:<target uid>`,
 * `s:<variation uid>`) and `uids` names the uid of every id inside, so another database reads it back in its own ids
 * (`localSnapshot`). production_plan_links.step_key and a production's meta.planStep hold the same global keys.
 */
export type SnapshotUids = { v: Record<string, string>; p: Record<string, string>; r: Record<string, string>; g: Record<string, string> };
export type PlanSnapshot = CalcResult & { at: string; uids?: SnapshotUids };

const TABLES = { v: "variations", p: "products", r: "recipes", g: "recipe_ingredient_groups" } as const;
type K = keyof typeof TABLES;

async function uidMap(db: Exec, k: K, ids: number[]) {
  const m = new Map<number, string>();
  const u = [...new Set(ids.filter((i) => i > 0))];
  if (!u.length) return m;
  const rows = await db.execute<{ id: number; uid: string }>(sql`select id, uid::text as uid from ${sql.raw(TABLES[k])} where id in (${sql.join(u.map((i) => sql`${i}`), sql`, `)})`);
  for (const r of rows) m.set(Number(r.id), r.uid);
  return m;
}
async function idMap(db: Exec, k: K, uids: string[]) {
  const m = new Map<string, number>();
  const u = [...new Set(uids)];
  if (!u.length) return m;
  const rows = await db.execute<{ id: number; uid: string }>(sql`select id, uid::text as uid from ${sql.raw(TABLES[k])} where uid::text in (${sql.join(u.map((i) => sql`${i}`), sql`, `)})`);
  for (const r of rows) m.set(r.uid, Number(r.id));
  return m;
}

/** Rewrites every id of a calculation result through `f` (variation, product, recipe, ingredient group). */
function mapIds(r: CalcResult, f: (k: K, id: number) => number): CalcResult {
  const g = (id: number | null) => (id == null ? null : f("g", id));
  return {
    ...r,
    steps: r.steps.map((st) => ({ ...st, variationId: f("v", st.variationId), productId: f("p", st.productId), recipeId: f("r", st.recipeId),
      outputs: st.outputs.map((o) => ({ ...o, variationId: f("v", o.variationId), productId: f("p", o.productId) })),
      ingredients: st.ingredients.map((i) => ({ ...i, variationId: f("v", i.variationId), productId: f("p", i.productId), groupId: g(i.groupId) })) })),
    materials: r.materials.map((m) => ({ ...m, variationId: f("v", m.variationId), productId: f("p", m.productId) })),
  };
}
function idsIn(r: CalcResult) {
  const out: Record<K, number[]> = { v: [], p: [], r: [], g: [] };
  mapIds(r, (k, id) => { out[k].push(id); return id; });
  return out;
}

/** The snapshot to store: semi-finished step keys made global, and the uid of every id inside. Target keys must already be target uids. */
export async function globalSnapshot(db: Exec, result: CalcResult): Promise<PlanSnapshot> {
  const ids = idsIn(result);
  const maps = { v: await uidMap(db, "v", ids.v), p: await uidMap(db, "p", ids.p), r: await uidMap(db, "r", ids.r), g: await uidMap(db, "g", ids.g) };
  const key = (k: string) => (k.startsWith("s:") ? `s:${maps.v.get(Number(k.slice(2))) ?? k.slice(2)}` : k);
  const uids = Object.fromEntries((Object.keys(maps) as K[]).map((k) => [k, Object.fromEntries([...maps[k]].map(([id, u]) => [String(id), u]))])) as SnapshotUids;
  return {
    ...result,
    steps: result.steps.map((st) => ({ ...st, key: key(st.key), feeds: st.feeds.map(key) })),
    materials: result.materials.map((m) => ({ ...m, usedBy: m.usedBy.map(key) })),
    at: new Date().toISOString(), uids,
  };
}

/** A stored snapshot in this database's ids (a row not synced here yet becomes id 0, which matches nothing). */
export async function localSnapshot(db: Exec, snap: PlanSnapshot | null): Promise<PlanSnapshot | null> {
  if (!snap?.uids) return snap;
  const u = snap.uids;
  const maps = { v: await idMap(db, "v", Object.values(u.v)), p: await idMap(db, "p", Object.values(u.p)), r: await idMap(db, "r", Object.values(u.r)), g: await idMap(db, "g", Object.values(u.g ?? {})) };
  return { ...snap, ...mapIds(snap, (k, id) => { const uid = u[k]?.[String(id)]; return uid ? (maps[k].get(uid) ?? 0) : id; }) };
}

/** Active recipes of the business, as the calculation wants them, and which recipe makes each product by default. */
export async function loadRecipes(db: Exec, bid: number) {
  const rows = await db.execute<{ id: number; name: string; pct: string; pc: string; cost_allocation: string }>(sql`
    select id, name, production_cost_type as pct, production_cost as pc, cost_allocation from recipes
    where business_id = ${bid} and deleted_at is null and is_active`);
  const recipes = new Map<number, CalcRecipe & { costAllocation: string }>();
  for (const r of rows) recipes.set(Number(r.id), { id: Number(r.id), name: r.name, productionCostType: r.pct, productionCost: r.pc, costAllocation: r.cost_allocation, outputs: [], ingredients: [] });
  if (!recipes.size) return { recipes, defaultRecipe: new Map<number, number>() };
  const outs = await db.execute<{ recipe_id: number; product_id: number; variation_id: number; pname: string; vname: string; unit: string | null; quantity: string; is_primary: boolean; share: string; is_default: boolean; manage_stock: boolean }>(sql`
    select o.recipe_id, o.product_id, o.variation_id, p.name as pname, v.name as vname, u.short_name as unit, o.quantity, o.is_primary, o.cost_share_percent as share, o.is_default_for_variation as is_default, p.manage_stock
    from recipe_outputs o join recipes r on r.id = o.recipe_id join products p on p.id = o.product_id join variations v on v.id = o.variation_id left join units u on u.id = p.unit_id
    where r.business_id = ${bid} and r.deleted_at is null and r.is_active order by o.recipe_id, o.is_primary desc, o.sort_order`);
  const ings = await db.execute<{ recipe_id: number; product_id: number; variation_id: number; pname: string; vname: string; unit: string | null; quantity: string; waste: string; group_id: number | null }>(sql`
    select i.recipe_id, i.product_id, i.variation_id, p.name as pname, v.name as vname, u.short_name as unit, i.quantity, i.waste_percent as waste, i.group_id
    from recipe_ingredients i join recipes r on r.id = i.recipe_id join products p on p.id = i.product_id join variations v on v.id = i.variation_id left join units u on u.id = p.unit_id
    where r.business_id = ${bid} and r.deleted_at is null and r.is_active order by i.recipe_id, i.sort_order`);
  for (const o of outs) recipes.get(Number(o.recipe_id))?.outputs.push({ productId: Number(o.product_id), variationId: Number(o.variation_id), name: label(o.pname, o.vname), unit: o.unit ?? "", quantity: o.quantity, isPrimary: o.is_primary, costSharePercent: o.share });
  for (const i of ings) recipes.get(Number(i.recipe_id))?.ingredients.push({ productId: Number(i.product_id), variationId: Number(i.variation_id), name: label(i.pname, i.vname), unit: i.unit ?? "", quantity: i.quantity, wastePercent: i.waste, groupId: i.group_id == null ? null : Number(i.group_id) });
  // default recipe per product: marked default › a recipe where it is the main output › any recipe that makes it.
  // Products that keep no stock of their own (cut to order) are never made into stock (docs/17, 2026-09-18).
  const defaultRecipe = new Map<number, number>(); const rank = new Map<number, number>();
  for (const o of outs) {
    if (!o.manage_stock) continue;
    const v = Number(o.variation_id), score = o.is_default ? 3 : o.is_primary ? 2 : 1;
    if ((rank.get(v) ?? 0) < score) { rank.set(v, score); defaultRecipe.set(v, Number(o.recipe_id)); }
  }
  return { recipes, defaultRecipe };
}

/** Free stock at a location: on hand less what sales orders hold. */
export async function loadStock(db: Exec, bid: number, locationId: number) {
  const rows = await db.execute<{ variation_id: number; q: string }>(sql`
    select sl.variation_id, (sl.qty_on_hand - sl.qty_reserved)::text as q from stock_levels sl join locations l on l.id = sl.location_id
    where l.business_id = ${bid} and sl.location_id = ${locationId}`);
  return new Map(rows.map((r) => [Number(r.variation_id), D(r.q)]));
}

/** Open purchase orders at the location (ordered, not yet received), due by `dueBy` when given. */
export async function loadOnOrder(db: Exec, bid: number, locationId: number, dueBy: string | null) {
  const rows = await db.execute<{ variation_id: number; q: string }>(sql`
    select dl.variation_id, sum(greatest(coalesce(dl.quantity_ordered, dl.quantity) - coalesce(dl.quantity_received, 0), 0) * dl.unit_multiplier)::text as q
    from document_lines dl join documents d on d.id = dl.document_id
    where d.business_id = ${bid} and d.type = 'purchase' and d.status in ('ordered', 'partially_received') and d.location_id = ${locationId}
      ${dueBy ? sql`and (d.expected_at is null or d.expected_at <= ${dueBy})` : sql``}
    group by dl.variation_id`);
  return new Map(rows.map((r) => [Number(r.variation_id), D(r.q)]));
}

/** Unit cost for the estimate: average of what is in stock at the location, else the product's purchase price. */
export async function loadCosts(db: Exec, bid: number, locationId: number) {
  const rows = await db.execute<{ id: number; c: string | null }>(sql`
    select v.id, coalesce((select sum(l.qty_remaining * l.unit_cost) / nullif(sum(l.qty_remaining), 0) from stock_layers l where l.variation_id = v.id and l.location_id = ${locationId} and l.qty_remaining > 0),
      (select l.unit_cost from stock_layers l where l.variation_id = v.id order by l.received_at desc limit 1), v.purchase_price_exc)::text as c
    from variations v where v.business_id = ${bid} and v.deleted_at is null`);
  return new Map(rows.map((r) => [Number(r.id), D(r.c)]));
}

/** A plan's productions: step key → status ('final' wins over a draft; cancelled ones don't count). */
export async function planProductions(db: Exec, planIds: number[]) {
  const out = new Map<number, Map<string, { ids: number[]; final: boolean }>>();
  if (!planIds.length) return out;
  const rows = await db.execute<{ plan_id: number; step_key: string | null; id: number; status: string }>(sql`
    select pl.plan_id, pl.step_key, d.id, d.status from production_plan_links pl join documents d on d.id = pl.document_id
    where pl.kind = 'production' and d.status <> 'cancelled' and pl.plan_id in (${sql.join(planIds.map((i) => sql`${i}`), sql`, `)})`);
  for (const r of rows) {
    const m = out.get(Number(r.plan_id)) ?? new Map(); out.set(Number(r.plan_id), m);
    const k = r.step_key ?? ""; const e = m.get(k) ?? { ids: [], final: false };
    e.ids.push(Number(r.id)); if (r.status === "final") e.final = true; m.set(k, e);
  }
  return out;
}

/** What a plan still needs: the ingredients of its steps that are not finalised yet. */
export function remainingNeeds(steps: CalcStep[], finished: (key: string) => boolean) {
  const need = new Map<number, Decimal>();
  for (const st of steps) {
    if (finished(st.key)) continue;
    for (const i of st.ingredients) need.set(i.variationId, (need.get(i.variationId) ?? new Decimal(0)).plus(D(i.quantity)));
  }
  return need;
}

/** Σ of what the OTHER open plans at the location still hold. */
export async function loadHeld(db: Exec, bid: number, locationId: number, excludePlanId: number | null) {
  const raw = await db.execute<{ id: number; snapshot: PlanSnapshot | null }>(sql`
    select id, snapshot from production_plans where business_id = ${bid} and location_id = ${locationId} and deleted_at is null
      and status in ('approved', 'in_production') ${excludePlanId ? sql`and id <> ${excludePlanId}` : sql``}`);
  const plans = await Promise.all(raw.map(async (p) => ({ id: p.id, snapshot: await localSnapshot(db, p.snapshot) })));
  const held = new Map<number, Decimal>();
  const prods = await planProductions(db, plans.map((p) => Number(p.id)));
  for (const p of plans) {
    if (!p.snapshot) continue;
    const done = prods.get(Number(p.id));
    for (const [v, q] of remainingNeeds(p.snapshot.steps, (k) => !!done?.get(k)?.final)) {
      held.set(v, (held.get(v) ?? new Decimal(0)).plus(q));
    }
  }
  return held;
}

/**
 * After a production is finalised or cancelled (manufacturing.ts): move the plan it belongs to along.
 * approved → in_production on the first finalised production; → done when every line is made; a cancelled one can
 * send it back. A plan closed by hand (closed_at set) is left alone.
 */
export async function syncPlanProgress(tx: Exec, bid: number, documentId: number, userId: number) {
  const link = (await tx.execute<{ plan_id: number }>(sql`select pl.plan_id from production_plan_links pl join production_plans p on p.id = pl.plan_id
    where pl.document_id = ${documentId} and p.business_id = ${bid} limit 1`))[0];
  if (!link) return;
  const planId = Number(link.plan_id);
  const [plan] = await tx.execute<{ status: string; closed_at: string | null }>(sql`select status, closed_at from production_plans where id = ${planId} for update`);
  if (!plan || plan.closed_at || plan.status === "cancelled" || plan.status === "draft") return;
  const made = await targetProgress(tx, planId);
  const anyFinal = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from production_plan_links pl join documents d on d.id = pl.document_id where pl.plan_id = ${planId} and pl.kind = 'production' and d.status = 'final'`))[0]!.n > 0;
  const allMade = made.length > 0 && made.every((t) => D(t.made).gte(D(t.quantity).mul(0.9995)));
  const next = allMade ? "done" : anyFinal ? "in_production" : "approved";
  if (next !== plan.status) {
    await tx.execute(sql`update production_plans set status = ${next}, updated_at = now() where id = ${planId}`);
    await logEvent(tx as never, { businessId: bid, userId, entity: "production_plan", entityId: planId, action: `status_${next}`, changes: { byProduction: documentId } });
  }
}

/** Per target: planned qty and what finalised productions of its step made of that product. */
export async function targetProgress(db: Exec, planId: number) {
  return db.execute<{ id: number; variation_id: number; quantity: string; made: string }>(sql`
    select t.id, t.variation_id, t.quantity::text, coalesce((
      select sum(dl.quantity * dl.unit_multiplier) from production_plan_links pl join documents d on d.id = pl.document_id
        join document_lines dl on dl.document_id = d.id and dl.is_output and dl.variation_id = t.variation_id
      where pl.plan_id = t.plan_id and pl.kind = 'production' and pl.step_key = 't:' || t.uid::text and d.status = 'final'), 0)::text as made
    from production_plan_targets t where t.plan_id = ${planId} order by t.sort_order, t.id`);
}
