import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import type { CalcStep } from "./planning-calc";
import { label, localSnapshot, type PlanSnapshot } from "./planning-data";

/**
 * modules/production-planning.md §Plan vs real life — what a plan step said it would take (worked out when the plan
 * was approved: materials with their waste allowance, the recipe's production cost, the output) against what the
 * productions made from that step really used, made, wasted and cost once finalised. The production keeps every
 * real-life change (more or less material, a different production cost, wasted output); this only reads both sides.
 *
 * Planned material cost = the plan's estimated unit cost of each material (bought: its est. cost ÷ need;
 * semi-finished: what its own step makes it for). Actual = the FIFO cost the finalised production booked.
 */

type Exec = Pick<Db, "execute">;
const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();
const s2 = (v: Decimal) => v.toDecimalPlaces(2).toString();

export type VarianceMaterial = {
  variationId: number; productId: number; name: string; unit: string;
  plannedQty: string; wasteAllowance: string; actualQty: string | null; diffQty: string | null;
  plannedCost: string | null; actualCost: string | null; diffCost: string | null;
  /** used in real life but not in the plan, or planned but not used */
  note: "extra" | "not_used" | null;
};
export type VarianceProduction = { id: number; docNo: string | null; status: string; date: string };
export type VarianceStep = {
  planId: number; planNo: string; key: string; kind: "target" | "semi"; name: string; unit: string; variationId: number; productId: number;
  recipeName: string; productions: VarianceProduction[];
  /** not_made = no production yet; in_progress = only drafts; done = at least one finalised */
  state: "not_made" | "in_progress" | "done";
  planned: { qty: string; materialCost: string | null; productionCost: string | null; totalCost: string | null; unitCost: string | null; wasteAllowance: string };
  actual: { qty: string; expected: string; wasted: string; materialCost: string | null; productionCost: string | null; totalCost: string | null; unitCost: string | null; yieldPct: string | null } | null;
  diff: { qty: string; materialCost: string | null; productionCost: string | null; totalCost: string | null; unitCost: string | null } | null;
  materials: VarianceMaterial[];
};

const pcOf = (st: Pick<CalcStep, "productionCostType" | "productionCost">, mat: Decimal, primaryQty: Decimal) =>
  st.productionCostType === "percentage" ? mat.mul(D(st.productionCost)).div(100)
    : st.productionCostType === "per_unit" ? D(st.productionCost).mul(primaryQty) : D(st.productionCost);

/** The plan's estimated unit cost of every material it uses (see the header). */
function plannedUnitCosts(snap: PlanSnapshot) {
  const m = new Map<number, Decimal>();
  for (const x of snap.materials) if (!x.make && x.estCost != null && D(x.needed).gt(0)) m.set(x.variationId, D(x.estCost).div(D(x.needed)));
  for (const st of snap.steps) if (st.kind === "semi" && st.estUnitCost != null) m.set(st.variationId, D(st.estUnitCost));
  return m;
}

type DocRow = { plan_id: number; step_key: string; id: number; doc_no: string | null; status: string; doc_date: string; grand_total: string };
type LineRow = { document_id: number; variation_id: number; product_id: number; is_output: boolean; quantity: string; expected_qty: string | null; wasted_qty: string | null; line_total: string | null; pname: string; vname: string; unit: string | null };

/** Planned vs actual of every step of these plans (ids of this business, already location-checked by the caller). */
export async function planVariance(db: Exec, session: Session, planIds: number[]): Promise<VarianceStep[]> {
  if (!planIds.length) return [];
  const bid = session.business!.id;
  const showCost = can(session, "manufacturing.recipe.view_cost");
  const ids = sql.join(planIds.map((x) => sql`${x}`), sql`, `);
  const plans = await db.execute<{ id: number; plan_no: string; snapshot: PlanSnapshot | null }>(sql`
    select id, plan_no, snapshot from production_plans where business_id = ${bid} and id in (${ids}) and deleted_at is null and snapshot is not null`);
  const docs = await db.execute<DocRow>(sql`
    select pl.plan_id, pl.step_key, d.id, d.doc_no, d.status, d.doc_date::text, d.grand_total::text
    from production_plan_links pl join documents d on d.id = pl.document_id
    where pl.plan_id in (${ids}) and pl.kind = 'production' and d.business_id = ${bid} and d.status <> 'cancelled' order by d.id`);
  const docIds = docs.map((d) => Number(d.id));
  const lines = docIds.length ? await db.execute<LineRow>(sql`
    select dl.document_id, dl.variation_id, dl.product_id, dl.is_output, (dl.quantity * dl.unit_multiplier)::text as quantity, dl.expected_qty::text, dl.wasted_qty::text, dl.line_total::text,
      p.name as pname, v.name as vname, u.short_name as unit
    from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id left join units u on u.id = p.unit_id
    where dl.document_id in (${sql.join(docIds.map((x) => sql`${x}`), sql`, `)})`) : [];
  const linesOf = new Map<number, LineRow[]>();
  for (const l of lines) { const k = Number(l.document_id); if (!linesOf.has(k)) linesOf.set(k, []); linesOf.get(k)!.push(l); }

  const out: VarianceStep[] = [];
  for (const p of plans) {
    const snap = await localSnapshot(db, p.snapshot);
    if (!snap) continue;
    const unitCost = plannedUnitCosts(snap);
    for (const st of [...snap.steps].sort((a, b) => b.level - a.level || a.name.localeCompare(b.name))) {
      const mine = docs.filter((d) => Number(d.plan_id) === Number(p.id) && d.step_key === st.key);
      const finals = mine.filter((d) => d.status === "final");
      const primary = st.outputs.find((o) => o.variationId === st.variationId) ?? st.outputs[0]!;
      const share = st.outputs.length === 1 ? new Decimal(1) : D(primary.costSharePercent).div(100);

      // planned
      let pMat = new Decimal(0), pWaste = new Decimal(0);
      const pm = new Map<number, { qty: Decimal; waste: Decimal; cost: Decimal; productId: number; name: string; unit: string }>();
      for (const i of st.ingredients) {
        const q = D(i.quantity), w = D(i.wastePercent);
        const allowance = w.gt(0) ? q.minus(q.div(D(1).plus(w.div(100)))) : new Decimal(0);
        const c = q.mul(unitCost.get(i.variationId) ?? 0);
        const cur = pm.get(i.variationId);
        pm.set(i.variationId, { qty: (cur?.qty ?? new Decimal(0)).plus(q), waste: (cur?.waste ?? new Decimal(0)).plus(allowance), cost: (cur?.cost ?? new Decimal(0)).plus(c), productId: i.productId, name: i.name, unit: i.unit });
        pMat = pMat.plus(c); pWaste = pWaste.plus(allowance);
      }
      const pPc = pcOf(st, pMat, D(primary.quantity));
      const pTotal = pMat.plus(pPc);
      const pUnit = D(primary.quantity).gt(0) ? pTotal.mul(share).div(D(primary.quantity)) : null;

      // actual: every finalised production of the step together
      let actual: VarianceStep["actual"] = null, diff: VarianceStep["diff"] = null;
      const am = new Map<number, { qty: Decimal; cost: Decimal; productId: number; name: string; unit: string }>();
      if (finals.length) {
        let made = new Decimal(0), expected = new Decimal(0), wasted = new Decimal(0), aMat = new Decimal(0), grand = new Decimal(0), primaryCost = new Decimal(0);
        for (const d of finals) {
          grand = grand.plus(D(d.grand_total));
          for (const l of linesOf.get(Number(d.id)) ?? []) {
            if (l.is_output) {
              if (Number(l.variation_id) !== st.variationId) continue;
              made = made.plus(D(l.quantity)); expected = expected.plus(D(l.expected_qty ?? l.quantity)); wasted = wasted.plus(D(l.wasted_qty)); primaryCost = primaryCost.plus(D(l.line_total));
            } else {
              const v = Number(l.variation_id); const cur = am.get(v);
              am.set(v, { qty: (cur?.qty ?? new Decimal(0)).plus(D(l.quantity)), cost: (cur?.cost ?? new Decimal(0)).plus(D(l.line_total)), productId: Number(l.product_id), name: label(l.pname, l.vname), unit: l.unit ?? "" });
              aMat = aMat.plus(D(l.line_total));
            }
          }
        }
        const aPc = grand.minus(aMat);
        const aUnit = made.gt(0) ? primaryCost.div(made) : null;
        actual = { qty: s4(made), expected: s4(expected), wasted: s4(wasted), materialCost: s2(aMat), productionCost: s2(aPc), totalCost: s2(grand), unitCost: aUnit ? s4(aUnit) : null,
          yieldPct: expected.gt(0) ? made.mul(100).div(expected).toDecimalPlaces(2).toString() : null };
        diff = { qty: s4(made.minus(D(primary.quantity))), materialCost: s2(aMat.minus(pMat)), productionCost: s2(aPc.minus(pPc)), totalCost: s2(grand.minus(pTotal)),
          unitCost: aUnit && pUnit ? s4(aUnit.minus(pUnit)) : null };
      }

      const materials: VarianceMaterial[] = [];
      for (const [v, x] of pm) {
        const a = am.get(v);
        materials.push({ variationId: v, productId: x.productId, name: x.name, unit: x.unit, plannedQty: s4(x.qty), wasteAllowance: s4(x.waste),
          actualQty: actual ? s4(a?.qty ?? new Decimal(0)) : null, diffQty: actual ? s4((a?.qty ?? new Decimal(0)).minus(x.qty)) : null,
          plannedCost: s2(x.cost), actualCost: actual ? s2(a?.cost ?? new Decimal(0)) : null, diffCost: actual ? s2((a?.cost ?? new Decimal(0)).minus(x.cost)) : null,
          note: actual && !a ? "not_used" : null });
      }
      for (const [v, a] of am) if (!pm.has(v)) materials.push({ variationId: v, productId: a.productId, name: a.name, unit: a.unit, plannedQty: "0", wasteAllowance: "0",
        actualQty: s4(a.qty), diffQty: s4(a.qty), plannedCost: "0", actualCost: s2(a.cost), diffCost: s2(a.cost), note: "extra" });

      const step: VarianceStep = {
        planId: Number(p.id), planNo: p.plan_no, key: st.key, kind: st.kind, name: st.name, unit: st.unit, variationId: st.variationId, productId: st.productId, recipeName: st.recipeName,
        productions: mine.map((d) => ({ id: Number(d.id), docNo: d.doc_no, status: d.status, date: d.doc_date })),
        state: finals.length ? "done" : mine.length ? "in_progress" : "not_made",
        planned: { qty: primary.quantity, materialCost: s2(pMat), productionCost: s2(pPc), totalCost: s2(pTotal), unitCost: pUnit ? s4(pUnit) : null, wasteAllowance: s4(pWaste) },
        actual, diff, materials,
      };
      out.push(showCost ? step : hideCost(step));
    }
  }
  return out;
}

function hideCost(s: VarianceStep): VarianceStep {
  return {
    ...s,
    planned: { ...s.planned, materialCost: null, productionCost: null, totalCost: null, unitCost: null },
    actual: s.actual ? { ...s.actual, materialCost: null, productionCost: null, totalCost: null, unitCost: null } : null,
    diff: s.diff ? { ...s.diff, materialCost: null, productionCost: null, totalCost: null, unitCost: null } : null,
    materials: s.materials.map((m) => ({ ...m, plannedCost: null, actualCost: null, diffCost: null })),
  };
}

/** The plan a production was made from, with its step's planned vs actual (production view and edit form). */
export async function productionPlan(session: Session, documentId: number) {
  if (!can(session, "mfg_planning.view")) return null;
  const db = await getDb();
  const [l] = await db.execute<{ plan_id: number; plan_no: string; step_key: string | null; status: string }>(sql`
    select pl.plan_id, p.plan_no, pl.step_key, p.status from production_plan_links pl join production_plans p on p.id = pl.plan_id
    where pl.document_id = ${documentId} and pl.kind = 'production' and p.business_id = ${session.business!.id} and p.deleted_at is null limit 1`);
  if (!l) return null;
  const steps = await planVariance(db, session, [Number(l.plan_id)]);
  const step = steps.find((s) => s.key === l.step_key) ?? null;
  return { planId: Number(l.plan_id), planNo: l.plan_no, planStatus: l.status, step };
}
