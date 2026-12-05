import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import { inMyLocations } from "@/lib/auth/locations";
import { label, loadCosts, localSnapshot, type PlanSnapshot } from "./planning-data";
import { planVariance, type VarianceStep } from "./plan-variance";

/**
 * The Production order sheet (modules/manufacturing.md §Production order print): one page per batch, in the layout
 * feed mills and kitchens use on the floor — the product and its code, batch, required and produced qty, then every
 * raw material with its code, qty, cost per unit and total, the totals, cost per unit / per bag, selling price,
 * labour (production cost), who it is for, and signatures.
 *
 * Two sources, one shape:
 * - a production: the qty it plans (draft) or used (final). A production from a plan also carries the plan's figures,
 *   so the sheet shows planned and actual side by side.
 * - a plan step not made yet: the plan's own figures, actual columns left blank to write in.
 * Costs: final = the FIFO cost booked; planned = the plan's estimate; a draft with no plan = today's stock cost.
 */

type Exec = Pick<Db, "execute">;
const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();
const s2 = (v: Decimal) => v.toDecimalPlaces(2).toString();

export type OrderLine = {
  code: string; name: string; unit: string;
  plannedQty: string | null; plannedUnitCost: string | null; plannedCost: string | null;
  actualQty: string | null; actualUnitCost: string | null; actualCost: string | null;
  note: "extra" | "not_used" | null;
};
export type OrderSheet = {
  ref: string; status: "planned" | "draft" | "final" | "cancelled"; docId: number | null; planId: number | null; planNo: string | null;
  product: { name: string; code: string; unit: string };
  recipe: { name: string; createdAt: string | null } | null;
  multiplier: string | null; batchNo: string | null;
  plannedDate: string | null; startDate: string | null; completedAt: string | null; location: string;
  requiredQty: string; producedQty: string | null; wastedQty: string | null;
  /** the product's second unit when it is a pack of the base unit (Bag = 30 kg) */
  pack: { name: string; size: string } | null;
  lines: OrderLine[];
  /** Σ qty when every material is in one unit (the mixing size), else null */
  mixing: { unit: string; planned: string | null; actual: string | null } | null;
  cost: {
    materials: { planned: string | null; actual: string | null };
    labour: { planned: string | null; actual: string | null };
    total: { planned: string | null; actual: string | null };
    perUnit: { planned: string | null; actual: string | null };
    perPack: { planned: string | null; actual: string | null } | null;
  } | null;
  sellPrice: { perUnit: string; perPack: string | null } | null;
  forWhom: string[]; forStock: boolean;
  outputs: Array<{ name: string; qty: string; unit: string; isPrimary: boolean }>;
  by: string | null; notes: string | null;
};

type ProdHead = { id: number; doc_no: string | null; status: string; doc_date: string; finalised_at: string | null; meta: Record<string, unknown> | null; notes: string | null;
  location_id: number; location: string; by: string | null; grand_total: string };
type ProdLine = { is_output: boolean; variation_id: number; product_id: number; pname: string; vname: string; sku: string; unit: string | null; quantity: string; expected_qty: string | null;
  wasted_qty: string | null; share: string | null; unit_cost: string | null; line_total: string | null; lot_number: string | null };

async function packOf(db: Exec, productId: number) {
  const [r] = await db.execute<{ name: string; short_name: string; m: string | null; sell: string; base_short: string | null }>(sql`
    select su.name, su.short_name, su.base_unit_multiplier::text as m, '0' as sell, bu.short_name as base_short
    from products p join units su on su.id = p.secondary_unit_id left join units bu on bu.id = p.unit_id where p.id = ${productId}`);
  return r && D(r.m).gt(1) ? { name: r.short_name || r.name, size: D(r.m).toString() } : null;
}
async function sellOf(db: Exec, variationId: number) {
  const [r] = await db.execute<{ sell: string }>(sql`select sell_price_inc::text as sell from variations where id = ${variationId}`);
  return r && D(r.sell).gt(0) ? r.sell : null;
}
async function recipeOf(db: Exec, bid: number, id: unknown) {
  if (!id) return null;
  const [r] = await db.execute<{ name: string; created_at: string }>(sql`select name, created_at::text from recipes where id = ${Number(id)} and business_id = ${bid}`);
  return r ? { name: r.name, createdAt: r.created_at } : null;
}
async function skus(db: Exec, ids: number[]) {
  if (!ids.length) return new Map<number, string>();
  const rows = await db.execute<{ id: number; sku: string }>(sql`select id, sku from variations where id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
  return new Map(rows.map((r) => [Number(r.id), r.sku]));
}
/** Customers whose sales orders a plan target is for (a target step), and whether part of it goes to stock. */
async function forWhom(db: Exec, planId: number, stepKey: string | null, qty: Decimal) {
  if (!stepKey?.startsWith("t:")) return { names: [] as string[], stock: true };
  const rows = await db.execute<{ name: string | null; q: string }>(sql`
    select c.display_name as name, sum(tl.quantity)::text as q from production_plan_targets t join production_plan_target_links tl on tl.target_id = t.id
      join document_lines dl on dl.id = tl.document_line_id join documents d on d.id = dl.document_id left join contacts c on c.id = d.contact_id
    where t.plan_id = ${planId} and 't:' || t.uid::text = ${stepKey} group by c.display_name`);
  const linked = rows.reduce((a, r) => a.plus(D(r.q)), new Decimal(0));
  return { names: rows.map((r) => r.name ?? "Customer"), stock: !rows.length || qty.gt(linked) };
}

function costBlock(showCost: boolean, matP: Decimal | null, matA: Decimal | null, labP: Decimal | null, labA: Decimal | null, qtyP: Decimal, qtyA: Decimal | null, share: Decimal, pack: OrderSheet["pack"]) {
  if (!showCost) return null;
  const totP = matP && labP ? matP.plus(labP) : matP, totA = matA && labA ? matA.plus(labA) : matA;
  const perP = totP && qtyP.gt(0) ? totP.mul(share).div(qtyP) : null, perA = totA && qtyA?.gt(0) ? totA.mul(share).div(qtyA) : null;
  const n = (v: Decimal | null) => (v ? s2(v) : null), n4 = (v: Decimal | null) => (v ? s4(v) : null);
  return {
    materials: { planned: n(matP), actual: n(matA) }, labour: { planned: n(labP), actual: n(labA) }, total: { planned: n(totP), actual: n(totA) },
    perUnit: { planned: n4(perP), actual: n4(perA) },
    perPack: pack ? { planned: perP ? s4(perP.mul(D(pack.size))) : null, actual: perA ? s4(perA.mul(D(pack.size))) : null } : null,
  };
}
const sameUnit = (lines: OrderLine[]) => { const u = new Set(lines.map((l) => l.unit)); return u.size === 1 ? [...u][0]! : null; };
const sum = (lines: OrderLine[], k: "plannedQty" | "actualQty") => lines.some((l) => l[k] != null) ? s4(lines.reduce((a, l) => a.plus(D(l[k])), new Decimal(0))) : null;

/** The sheet of one production (draft or final), with its plan's figures when it came from a plan. */
export async function productionOrder(session: Session, id: number, dbIn?: Exec): Promise<OrderSheet | null> {
  const db = dbIn ?? await getDb(); const bid = session.business!.id;
  const showCost = can(session, "manufacturing.recipe.view_cost");
  const [d] = await db.execute<ProdHead>(sql`
    select d.id, d.doc_no, d.status, d.doc_date::text, d.finalised_at::text, d.meta, d.notes, d.location_id, l.name as location, trim(concat(u.first_name, ' ', u.last_name)) as by, d.grand_total::text
    from documents d join locations l on l.id = d.location_id left join users u on u.id = d.created_by
    where d.id = ${id} and d.business_id = ${bid} and d.type = 'production'`);
  if (!d || !inMyLocations(session, Number(d.location_id))) return null;
  const lines = await db.execute<ProdLine>(sql`
    select dl.is_output, dl.variation_id, dl.product_id, p.name as pname, v.name as vname, v.sku, un.short_name as unit, (dl.quantity * dl.unit_multiplier)::text as quantity,
      dl.expected_qty::text, dl.wasted_qty::text, dl.cost_share_percent::text as share, dl.unit_price_exc::text as unit_cost, dl.line_total::text, dl.lot_number
    from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id left join units un on un.id = p.unit_id
    where dl.document_id = ${id} order by dl.line_no`);
  const meta = (d.meta ?? {}) as { recipeId?: number; batchMultiplier?: number; primaryVariationId?: number; productionCost?: number; productionCostType?: string };
  const outs = lines.filter((l) => l.is_output), ings = lines.filter((l) => !l.is_output);
  const primary = outs.find((o) => Number(o.variation_id) === Number(meta.primaryVariationId)) ?? outs[0];
  if (!primary) return null;
  const final = d.status === "final";

  // the plan behind it (planned figures) — or, with no plan, the draft's own qty at today's stock cost
  const [link] = await db.execute<{ plan_id: number; plan_no: string; step_key: string | null }>(sql`
    select pl.plan_id, p.plan_no, pl.step_key from production_plan_links pl join production_plans p on p.id = pl.plan_id
    where pl.document_id = ${id} and pl.kind = 'production' and p.deleted_at is null limit 1`);
  let step: VarianceStep | null = null;
  if (link && can(session, "mfg_planning.view")) step = (await planVariance(db, session, [Number(link.plan_id)])).find((x) => x.key === link.step_key) ?? null;
  const today = !step && !final && showCost ? await loadCosts(db, bid, Number(d.location_id)) : null;

  const out: OrderLine[] = [];
  const byVar = new Map<number, ProdLine[]>();
  for (const l of ings) { const k = Number(l.variation_id); if (!byVar.has(k)) byVar.set(k, []); byVar.get(k)!.push(l); }
  const planned = new Map((step?.materials ?? []).map((m) => [m.variationId, m]));
  const codes = await skus(db, [...planned.keys()].filter((v) => !byVar.has(v)));
  for (const [v, ls] of byVar) {
    const l0 = ls[0]!;
    const q = ls.reduce((a, l) => a.plus(D(l.quantity)), new Decimal(0)), c = ls.reduce((a, l) => a.plus(D(l.line_total)), new Decimal(0));
    const pm = planned.get(v);
    const pQty = pm ? D(pm.plannedQty) : final ? null : q;
    const pCost = pm ? (pm.plannedCost != null ? D(pm.plannedCost) : null) : pQty && today ? pQty.mul(today.get(v) ?? 0) : null;
    out.push({ code: l0.sku, name: label(l0.pname, l0.vname), unit: l0.unit ?? "",
      plannedQty: pQty ? s4(pQty) : null, plannedUnitCost: showCost && pCost && pQty?.gt(0) ? s4(pCost.div(pQty)) : null, plannedCost: showCost && pCost ? s2(pCost) : null,
      actualQty: final ? s4(q) : null, actualUnitCost: showCost && final && q.gt(0) ? s4(c.div(q)) : null, actualCost: showCost && final ? s2(c) : null,
      note: pm || !step ? null : "extra" });
  }
  for (const [v, pm] of planned) if (!byVar.has(v)) out.push({ code: codes.get(v) ?? "", name: pm.name, unit: pm.unit, plannedQty: pm.plannedQty,
    plannedUnitCost: showCost && pm.plannedCost != null && D(pm.plannedQty).gt(0) ? s4(D(pm.plannedCost).div(D(pm.plannedQty))) : null, plannedCost: showCost ? pm.plannedCost : null,
    actualQty: final ? "0" : null, actualUnitCost: null, actualCost: final && showCost ? "0" : null, note: final ? "not_used" : null });

  const pack = await packOf(db, Number(primary.product_id));
  const required = D(step ? step.planned.qty : primary.expected_qty ?? primary.quantity);
  const produced = final ? D(primary.quantity) : null;
  const matA = final ? ings.reduce((a, l) => a.plus(D(l.line_total)), new Decimal(0)) : null;
  const labA = final && matA ? D(d.grand_total).minus(matA) : null;
  const matP = step?.planned.materialCost != null ? D(step.planned.materialCost) : out.some((l) => l.plannedCost != null) ? out.reduce((a, l) => a.plus(D(l.plannedCost)), new Decimal(0)) : null;
  const pcP = step?.planned.productionCost != null ? D(step.planned.productionCost)
    : matP == null ? null : meta.productionCostType === "percentage" ? matP.mul(D(meta.productionCost)).div(100) : meta.productionCostType === "per_unit" ? D(meta.productionCost).mul(required) : D(meta.productionCost);
  const shareP = outs.length <= 1 ? new Decimal(1) : final && D(d.grand_total).gt(0) ? D(primary.line_total).div(D(d.grand_total)) : D(primary.share).gt(0) ? D(primary.share).div(100) : new Decimal(1);
  const sell = await sellOf(db, Number(primary.variation_id));
  const who = link ? await forWhom(db, Number(link.plan_id), link.step_key, required) : { names: [], stock: true };
  const recipe = await recipeOf(db, bid, meta.recipeId);
  const mixU = sameUnit(out);
  return {
    ref: d.doc_no ?? `Draft #${d.id}`, status: d.status === "cancelled" ? "cancelled" : final ? "final" : "draft", docId: Number(d.id),
    planId: link ? Number(link.plan_id) : null, planNo: link?.plan_no ?? null,
    product: { name: label(primary.pname, primary.vname), code: primary.sku, unit: primary.unit ?? "" }, recipe,
    multiplier: meta.batchMultiplier != null ? String(meta.batchMultiplier) : null, batchNo: primary.lot_number ?? d.doc_no,
    plannedDate: d.doc_date.slice(0, 10), startDate: d.doc_date.slice(0, 10), completedAt: d.finalised_at, location: d.location,
    requiredQty: s4(required), producedQty: produced ? s4(produced) : null, wastedQty: final ? s4(D(primary.wasted_qty)) : null, pack,
    lines: out, mixing: mixU ? { unit: mixU, planned: sum(out, "plannedQty"), actual: sum(out, "actualQty") } : null,
    cost: costBlock(showCost, matP, matA, pcP, labA, required, produced, shareP, pack),
    sellPrice: sell && can(session, "report.profit_loss") ? { perUnit: sell, perPack: pack ? s4(D(sell).mul(D(pack.size))) : null } : null,
    forWhom: who.names, forStock: who.stock,
    outputs: outs.map((o) => ({ name: label(o.pname, o.vname), qty: final ? s4(D(o.quantity)) : s4(D(o.expected_qty ?? o.quantity)), unit: o.unit ?? "", isPrimary: o === primary })),
    by: d.by, notes: d.notes,
  };
}

/** One sheet per step of a plan, deepest first: a step with a production prints that production's sheet. */
export async function planOrders(session: Session, planId: number): Promise<OrderSheet[]> {
  const db = await getDb(); const bid = session.business!.id;
  const showCost = can(session, "manufacturing.recipe.view_cost");
  const [p] = await db.execute<{ id: number; plan_no: string; status: string; location_id: number; location: string; plan_date: string; due_date: string | null; snapshot: PlanSnapshot | null; notes: string | null; by: string | null }>(sql`
    select p.id, p.plan_no, p.status, p.location_id, l.name as location, p.plan_date::text, p.due_date::text, p.snapshot, p.notes, trim(concat(u.first_name, ' ', u.last_name)) as by
    from production_plans p join locations l on l.id = p.location_id left join users u on u.id = p.created_by where p.id = ${planId} and p.business_id = ${bid} and p.deleted_at is null`);
  if (!p || !inMyLocations(session, Number(p.location_id))) return [];
  const snap = await localSnapshot(db, p.snapshot);
  if (!snap) return [];
  const variance = new Map((await planVariance(db, session, [planId])).map((v) => [v.key, v]));
  const sheets: OrderSheet[] = [];
  const ordered = [...snap.steps].sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
  for (const [i, st] of ordered.entries()) {
    const v = variance.get(st.key);
    const made = v?.productions.find((x) => x.status === "final") ?? v?.productions.find((x) => x.status === "draft");
    if (made) { const s = await productionOrder(session, made.id, db); if (s) { sheets.push(s); continue; } }
    // not made yet: the plan's own figures
    const primary = st.outputs.find((o) => o.variationId === st.variationId) ?? st.outputs[0]!;
    const codes = await skus(db, [st.variationId, ...st.ingredients.map((i) => i.variationId)]);
    const lines: OrderLine[] = (v?.materials ?? st.ingredients.map((i) => ({ variationId: i.variationId, name: i.name, unit: i.unit, plannedQty: i.quantity, plannedCost: null as string | null })))
      .map((m) => ({ code: codes.get(m.variationId) ?? "", name: m.name, unit: m.unit, plannedQty: m.plannedQty,
        plannedUnitCost: showCost && m.plannedCost != null && D(m.plannedQty).gt(0) ? s4(D(m.plannedCost).div(D(m.plannedQty))) : null, plannedCost: showCost ? m.plannedCost : null,
        actualQty: null, actualUnitCost: null, actualCost: null, note: null }));
    const pack = await packOf(db, st.productId);
    const sell = await sellOf(db, st.variationId);
    const share = st.outputs.length === 1 ? new Decimal(1) : D(primary.costSharePercent).div(100);
    const who = await forWhom(db, planId, st.key, D(st.quantity));
    const mixU = sameUnit(lines);
    sheets.push({
      ref: `${p.plan_no} · step ${i + 1}`, status: "planned", docId: null, planId, planNo: p.plan_no,
      product: { name: st.name, code: codes.get(st.variationId) ?? "", unit: st.unit }, recipe: await recipeOf(db, bid, st.recipeId), multiplier: st.multiplier, batchNo: null,
      plannedDate: p.due_date ?? p.plan_date, startDate: null, completedAt: null, location: p.location,
      requiredQty: primary.quantity, producedQty: null, wastedQty: null, pack, lines,
      mixing: mixU ? { unit: mixU, planned: sum(lines, "plannedQty"), actual: null } : null,
      cost: costBlock(showCost, v?.planned.materialCost != null ? D(v.planned.materialCost) : null, null, v?.planned.productionCost != null ? D(v.planned.productionCost) : null, null, D(primary.quantity), null, share, pack),
      sellPrice: sell && can(session, "report.profit_loss") ? { perUnit: sell, perPack: pack ? s4(D(sell).mul(D(pack.size))) : null } : null,
      forWhom: who.names, forStock: who.stock,
      outputs: st.outputs.map((o) => ({ name: o.name, qty: o.quantity, unit: o.unit, isPrimary: o.variationId === primary.variationId })),
      by: p.by, notes: p.notes,
    });
  }
  return sheets;
}
