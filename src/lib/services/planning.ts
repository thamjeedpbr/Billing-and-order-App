"use server";

import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { z } from "zod";
import { ulid } from "ulid";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action } from "@/lib/actions";
import { AppError } from "@/lib/errors";
import { can, ForbiddenError, requirePermission, assertServerSession, type Session } from "@/lib/auth/session";
import { assertMyLocation, inMyLocations, myLocationsSql } from "@/lib/auth/locations";
import { logEvent } from "@/lib/db/log";
import { localDay } from "@/lib/dates";
import { nextNumber } from "./numbering";
import { partyOptions } from "./party-options";
import { createPurchaseTx } from "./purchase-post";
import { supplierBillRule } from "@/lib/supplier-bill";
import { planRequirements, whatCanIMake, PlanCalcError, type CalcResult, type CalcStep, type CalcTarget } from "./planning-calc";
import { globalSnapshot, localSnapshot, label, loadCosts, loadHeld, loadOnOrder, loadRecipes, loadStock, remainingNeeds, targetProgress, type PlanSnapshot } from "./planning-data";

/** modules/production-planning.md — production plans (optional module mfg_planning, needs manufacturing). */

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();
const optDate = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()).default(null);
type Tx = Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0];

export type PlanSettings = { forecastDays: number; coverDays: number; roundToOrderQty: boolean; countOnOrder: boolean; wholeBatches: boolean; makeSemiFinished: boolean };
function planSettings(session: Session): PlanSettings {
  const m = ((session.business!.settings as Record<string, unknown>)?.manufacturing as Record<string, unknown> | undefined)?.planning as Partial<PlanSettings> | undefined;
  return { forecastDays: Number(m?.forecastDays) || 28, coverDays: Number(m?.coverDays) || 7, roundToOrderQty: m?.roundToOrderQty === true, countOnOrder: m?.countOnOrder !== false, wholeBatches: m?.wholeBatches === true, makeSemiFinished: m?.makeSemiFinished !== false };
}
const today = (session: Session) => localDay(new Date(), session.business!.timeZone);
const dayBefore = (d: string) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };

// ------------------------------------------------------------------ the numbers (shared by editor, approve, plan page)

type World = Awaited<ReturnType<typeof loadWorld>>;
async function loadWorld(db: Pick<Tx, "execute">, session: Session, p: { locationId: number; dueDate: string | null; excludePlanId: number | null }) {
  const bid = session.business!.id; const st = planSettings(session);
  const [{ recipes, defaultRecipe }, stock, held, onOrder, cost] = await Promise.all([
    loadRecipes(db, bid), loadStock(db, bid, p.locationId), loadHeld(db, bid, p.locationId, p.excludePlanId),
    st.countOnOrder ? loadOnOrder(db, bid, p.locationId, p.dueDate) : Promise.resolve(new Map<number, Decimal>()),
    loadCosts(db, bid, p.locationId),
  ]);
  return { recipes, defaultRecipe, stock, held, onOrder, cost };
}

function calc(world: World, targets: CalcTarget[], opts: { wholeBatches: boolean; makeSemiFinished: boolean }) {
  return planRequirements({ targets, recipes: world.recipes, defaultRecipe: world.defaultRecipe, stock: world.stock, held: world.held, onOrder: world.onOrder, cost: world.cost, ...opts });
}

/** Costs are recipe costs: hidden without manufacturing.recipe.view_cost (server-side, like the recipe screens). */
function stripCost<T extends { steps: CalcStep[]; materials: CalcResult["materials"]; estTotal: string | null }>(session: Session, r: T): T {
  if (can(session, "manufacturing.recipe.view_cost")) return r;
  return { ...r, estTotal: null, steps: r.steps.map((x) => ({ ...x, estCost: null, estUnitCost: null })), materials: r.materials.map((m) => ({ ...m, estCost: null })) };
}

const calcInput = z.object({
  planId: z.coerce.number().int().nullable().default(null),
  locationId: z.coerce.number().int(),
  dueDate: optDate,
  wholeBatches: z.boolean().default(false),
  makeSemiFinished: z.boolean().default(true),
  targets: z.array(z.object({ key: z.string(), variationId: z.coerce.number().int(), recipeId: z.coerce.number().int().nullable(), quantity: z.coerce.number().min(0), dueDate: optDate })),
});

/** The editor's live numbers. Never throws to the client. */
export async function calcPlanAction(raw: z.input<typeof calcInput>): Promise<{ ok: true; result: CalcResult } | { ok: false; message: string }> {
  const session = await requirePermission("mfg_planning.view");
  const p = calcInput.safeParse(raw);
  if (!p.success) return { ok: false, message: "Check the quantities" };
  if (!inMyLocations(session, p.data.locationId)) return { ok: false, message: "No access to this location" };
  const db = await getDb();
  try {
    const world = await loadWorld(db, session, { locationId: p.data.locationId, dueDate: p.data.dueDate, excludePlanId: p.data.planId });
    const targets = await namedTargets(world, p.data.targets);
    return { ok: true, result: stripCost(session, calc(world, targets, p.data)) };
  } catch (e) {
    if (e instanceof PlanCalcError || e instanceof AppError) return { ok: false, message: e.message };
    throw e;
  }
}

async function namedTargets(world: World, rows: Array<{ key: string; variationId: number; recipeId: number | null; quantity: number | string; dueDate?: string | null }>): Promise<CalcTarget[]> {
  return rows.map((t) => {
    const r = t.recipeId ? world.recipes.get(t.recipeId) : undefined;
    const o = r?.outputs.find((x) => x.variationId === t.variationId);
    if (t.recipeId && !o) throw new AppError("A recipe in the plan does not make its product any more — pick another recipe");
    return { key: t.key, productId: o?.productId ?? 0, variationId: t.variationId, name: o?.name ?? "Product", unit: o?.unit ?? "", quantity: t.quantity, recipeId: t.recipeId, dueDate: t.dueDate ?? null };
  });
}

// ------------------------------------------------------------------ options for the editor

export async function planningOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const locs = await db.execute<{ id: number; name: string }>(sql`select id, name from locations where business_id = ${bid} and deleted_at is null order by id`);
  const mine = locs.map((l) => ({ id: Number(l.id), name: l.name })).filter((l) => inMyLocations(session, l.id));
  const { recipes, defaultRecipe } = await loadRecipes(db, bid);
  // what can be planned: every product an active recipe makes into stock, with its recipes (default first)
  const makeable = new Map<number, { variationId: number; productId: number; name: string; unit: string; recipes: Array<{ id: number; name: string; batch: string }> }>();
  for (const r of recipes.values()) for (const o of r.outputs) {
    if (!defaultRecipe.has(o.variationId)) continue; // keeps no stock of its own
    const m = makeable.get(o.variationId) ?? { variationId: o.variationId, productId: o.productId, name: o.name, unit: o.unit, recipes: [] };
    m.recipes.push({ id: r.id, name: r.name, batch: D(o.quantity).toString() }); makeable.set(o.variationId, m);
  }
  for (const m of makeable.values()) m.recipes.sort((a, b) => Number(b.id === defaultRecipe.get(m.variationId)) - Number(a.id === defaultRecipe.get(m.variationId)) || a.name.localeCompare(b.name));
  // raw materials for "What can I make?"
  const materials = new Map<number, { variationId: number; name: string; unit: string }>();
  for (const r of recipes.values()) for (const i of r.ingredients) materials.set(i.variationId, { variationId: i.variationId, name: i.name, unit: i.unit });
  const st = planSettings(session);
  return {
    locations: mine,
    defaultLocationId: mine.find((l) => l.id === session.user.defaultLocationId)?.id ?? mine[0]?.id ?? null,
    makeable: [...makeable.values()].sort((a, b) => a.name.localeCompare(b.name)),
    materials: [...materials.values()].sort((a, b) => a.name.localeCompare(b.name)),
    sym: session.business!.currencySymbol,
    today: today(session),
    settings: st,
    canSeeCost: can(session, "manufacturing.recipe.view_cost"),
    canApprove: can(session, "mfg_planning.approve"),
  };
}

// ------------------------------------------------------------------ save (draft)

const planSchema = z.object({
  id: z.coerce.number().int().nullable().default(null),
  locationId: z.coerce.number({ message: "Pick a location" }).int(),
  planDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the plan date"),
  dueDate: optDate,
  wholeBatches: z.boolean().default(false),
  makeSemiFinished: z.boolean().default(true),
  notes: z.string().trim().nullable().default(null),
  approve: z.boolean().default(false),
  targets: z.array(z.object({
    variationId: z.coerce.number().int(),
    recipeId: z.coerce.number({ message: "Pick a recipe" }).int(),
    quantity: z.coerce.number().positive("Quantity must be more than 0"),
    dueDate: optDate,
    source: z.enum(["manual", "sales_order", "low_stock", "forecast", "what_can_i_make"]).default("manual"),
    links: z.array(z.object({ documentLineId: z.coerce.number().int(), quantity: z.coerce.number().positive() })).default([]),
  })).min(1, "Add at least one product to make"),
});

export const savePlan = action({
  schema: planSchema, permission: "mfg_planning.view",
  run: async (input, session) => {
    const need = input.id ? "mfg_planning.update" : "mfg_planning.create";
    if (!can(session, need)) throw new ForbiddenError(need);
    if (input.approve && !can(session, "mfg_planning.approve")) throw new ForbiddenError("mfg_planning.approve");
    assertMyLocation(session, input.locationId, "No access to this location");
    if (input.dueDate && input.dueDate < input.planDate) throw new AppError("The due date is before the plan date", "dueDate");
    const db = await getDb(); const bid = session.business!.id;
    const { recipes } = await loadRecipes(db, bid);
    const seen = new Set<string>();
    for (const t of input.targets) {
      const r = recipes.get(t.recipeId);
      if (!r) throw new AppError("A recipe in the plan is not active any more — pick another one");
      if (!r.outputs.some((o) => o.variationId === t.variationId)) throw new AppError(`Recipe "${r.name}" does not make that product`);
      const k = `${t.variationId}:${t.recipeId}:${t.dueDate ?? ""}`;
      if (seen.has(k)) throw new AppError("The same product is in the plan twice with the same recipe and date — add the quantities together");
      seen.add(k);
    }
    // the sales-order lines a target covers must be this business's open order lines
    const lineIds = input.targets.flatMap((t) => t.links.map((l) => l.documentLineId));
    if (lineIds.length) {
      const ok = await db.execute<{ id: number }>(sql`select dl.id from document_lines dl join documents d on d.id = dl.document_id
        where d.business_id = ${bid} and d.type = 'sales_order' and dl.id in (${sql.join(lineIds.map((i) => sql`${i}`), sql`, `)})`);
      if (ok.length !== new Set(lineIds).size) throw new AppError("A sales order in the plan was not found — pick it again");
    }

    const saved = await db.transaction(async (tx) => {
      let planId = input.id, planNo: string;
      if (planId) {
        const [p] = await tx.execute<{ status: string; plan_no: string; location_id: number }>(sql`select status, plan_no, location_id from production_plans where id = ${planId} and business_id = ${bid} and deleted_at is null for update`);
        if (!p) throw new AppError("Plan not found");
        assertMyLocation(session, Number(p.location_id), "Plan not found");
        if (p.status !== "draft") throw new AppError("Only a draft plan can be changed — reopen it first");
        planNo = p.plan_no;
        await tx.execute(sql`update production_plans set location_id = ${input.locationId}, plan_date = ${input.planDate}, due_date = ${input.dueDate}, whole_batches = ${input.wholeBatches},
          make_semi_finished = ${input.makeSemiFinished}, notes = ${input.notes}, updated_at = now() where id = ${planId}`);
        await tx.execute(sql`delete from production_plan_targets where plan_id = ${planId}`);
      } else {
        planNo = await nextNumber(tx as never, { businessId: bid, docType: "production_plan", fyStartMonth: session.business!.fyStartMonth ?? 4, timeZone: session.business!.timeZone });
        const [row] = await tx.insert(s.productionPlans).values({ businessId: bid, locationId: input.locationId, planNo, planDate: input.planDate, dueDate: input.dueDate,
          wholeBatches: input.wholeBatches, makeSemiFinished: input.makeSemiFinished, notes: input.notes, createdBy: session.user.id }).returning({ id: s.productionPlans.id });
        planId = row!.id;
      }
      let n = 0;
      for (const t of input.targets) {
        const o = recipes.get(t.recipeId)!.outputs.find((x) => x.variationId === t.variationId)!;
        const [row] = await tx.insert(s.productionPlanTargets).values({ planId: planId!, businessId: bid, productId: o.productId, variationId: t.variationId, recipeId: t.recipeId,
          quantity: s4(D(t.quantity)), dueDate: t.dueDate, source: t.source, sortOrder: n++ }).returning({ id: s.productionPlanTargets.id });
        for (const l of t.links) await tx.insert(s.productionPlanTargetLinks).values({ targetId: row!.id, documentLineId: l.documentLineId, quantity: s4(D(l.quantity)) }).onConflictDoNothing();
      }
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "production_plan", entityId: planId!, action: input.id ? "updated" : "created", changes: { planNo, targets: input.targets.length } });
      if (input.approve) await approveTx(tx, session, planId!);
      return { id: planId!, planNo };
    });
    revalidatePath("/manufacturing/plans");
    return saved;
  },
});

async function approveTx(tx: Tx, session: Session, planId: number) {
  const bid = session.business!.id;
  const [p] = await tx.execute<{ status: string; location_id: number; due_date: string | null; whole_batches: boolean; make_semi_finished: boolean }>(sql`
    select status, location_id, due_date::text, whole_batches, make_semi_finished from production_plans where id = ${planId} and business_id = ${bid} and deleted_at is null for update`);
  if (!p) throw new AppError("Plan not found");
  assertMyLocation(session, Number(p.location_id), "Plan not found");
  if (p.status !== "draft") throw new AppError("This plan is already approved");
  const targets = await tx.execute<{ id: number; uid: string; variation_id: number; recipe_id: number | null; quantity: string; due_date: string | null }>(sql`
    select id, uid::text as uid, variation_id, recipe_id, quantity::text, due_date::text from production_plan_targets where plan_id = ${planId} order by sort_order, id`);
  if (!targets.length) throw new AppError("Add at least one product to make");
  const world = await loadWorld(tx, session, { locationId: Number(p.location_id), dueDate: p.due_date, excludePlanId: planId });
  let result: CalcResult;
  try {
    result = calc(world, await namedTargets(world, targets.map((t) => ({ key: t.uid, variationId: Number(t.variation_id), recipeId: t.recipe_id == null ? null : Number(t.recipe_id), quantity: t.quantity, dueDate: t.due_date }))),
      { wholeBatches: p.whole_batches, makeSemiFinished: p.make_semi_finished });
  } catch (e) { if (e instanceof PlanCalcError) throw new AppError(e.message); throw e; }
  const snapshot = await globalSnapshot(tx, result);
  await tx.execute(sql`update production_plans set status = 'approved', snapshot = ${JSON.stringify(snapshot)}::jsonb, approved_by = ${session.user.id}, approved_at = now(), updated_at = now() where id = ${planId}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "production_plan", entityId: planId, action: "approved", changes: { steps: result.steps.length, short: result.materials.filter((m) => D(m.short).gt(0)).length } });
}

const idSchema = z.object({ id: z.coerce.number().int() });

export const approvePlan = action({
  schema: idSchema, permission: "mfg_planning.approve",
  run: async ({ id }, session) => {
    const db = await getDb();
    await db.transaction((tx) => approveTx(tx, session, id));
    revalidatePath("/manufacturing/plans"); revalidatePath(`/manufacturing/plans/${id}`);
    return { id };
  },
});

async function lockPlan(tx: Tx, session: Session, id: number) {
  const [p] = await tx.execute<{ id: number; status: string; plan_no: string; location_id: number; due_date: string | null; snapshot: PlanSnapshot | null; closed_at: string | null }>(sql`
    select id, status, plan_no, location_id, due_date::text, snapshot, closed_at from production_plans where id = ${id} and business_id = ${session.business!.id} and deleted_at is null for update`);
  if (!p) throw new AppError("Plan not found");
  assertMyLocation(session, Number(p.location_id), "Plan not found");
  return { ...p, snapshot: await localSnapshot(tx, p.snapshot) };
}
async function liveLinks(tx: Pick<Tx, "execute">, planId: number) {
  return tx.execute<{ document_id: number; kind: string; step_key: string | null; status: string; type: string; paid: string; received: boolean }>(sql`
    select pl.document_id, pl.kind, pl.step_key, d.status, d.type, d.paid_total::text as paid,
      exists (select 1 from document_lines dl where dl.document_id = d.id and coalesce(dl.quantity_received, 0) > 0) as received
    from production_plan_links pl join documents d on d.id = pl.document_id where pl.plan_id = ${planId} and d.status <> 'cancelled'`);
}

/** approved → draft (to change the targets). Only while nothing was made or bought from it. */
export const reopenPlan = action({
  schema: idSchema, permission: "mfg_planning.approve",
  run: async ({ id }, session) => {
    const db = await getDb();
    await db.transaction(async (tx) => {
      const p = await lockPlan(tx, session, id);
      if (p.status !== "approved") throw new AppError("Only an approved plan that has not started can be reopened");
      if ((await liveLinks(tx, id)).length) throw new AppError("This plan already has purchases or productions. Cancel them first, or cancel the plan and make a new one.");
      await tx.execute(sql`update production_plans set status = 'draft', snapshot = null, approved_by = null, approved_at = null, updated_at = now() where id = ${id}`);
      await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "production_plan", entityId: id, action: "reopened" });
    });
    revalidatePath(`/manufacturing/plans/${id}`); revalidatePath("/manufacturing/plans");
    return { id };
  },
});

/** Recompute an approved plan from today's recipes and stock (steps already made into productions are kept). */
export const refreshPlan = action({
  schema: idSchema, permission: "mfg_planning.approve",
  run: async ({ id }, session) => {
    const db = await getDb();
    await db.transaction(async (tx) => {
      const p = await lockPlan(tx, session, id);
      if (p.status !== "approved") throw new AppError("Only an approved plan that has not started can be refreshed");
      if ((await liveLinks(tx, id)).some((l) => l.kind === "production")) throw new AppError("Productions are already made from this plan — its steps can't change now");
      await tx.execute(sql`update production_plans set status = 'draft' where id = ${id}`);
      await approveTx(tx, session, id);
    });
    revalidatePath(`/manufacturing/plans/${id}`);
    return { id };
  },
});

export const cancelPlan = action({
  schema: idSchema.extend({ cancelDrafts: z.boolean().default(true) }), permission: "mfg_planning.cancel",
  run: async ({ id, cancelDrafts }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const res = await db.transaction(async (tx) => {
      const p = await lockPlan(tx, session, id);
      if (p.status === "cancelled" || p.status === "done") throw new AppError(`This plan is already ${p.status === "done" ? "done" : "cancelled"}`);
      const cancelled: string[] = [];
      if (cancelDrafts) {
        for (const l of await liveLinks(tx, id)) {
          // only what nothing has happened to yet: a draft production, a purchase still on order with nothing received or paid
          const untouched = (l.type === "production" && l.status === "draft") || (l.type === "purchase" && l.status === "ordered" && !l.received && D(l.paid).lte(0));
          if (!untouched) continue;
          const [d] = await tx.execute<{ doc_no: string | null }>(sql`update documents set status = 'cancelled', cancelled_at = now(), cancelled_reason = ${`Plan ${p.plan_no} cancelled`}, updated_at = now()
            where id = ${l.document_id} and business_id = ${bid} returning doc_no`);
          await logEvent(tx, { businessId: bid, userId: session.user.id, entity: l.type, entityId: Number(l.document_id), action: "cancelled", changes: { byPlan: p.plan_no } });
          cancelled.push(d?.doc_no ?? `#${l.document_id}`);
        }
      }
      await tx.execute(sql`update production_plans set status = 'cancelled', updated_at = now() where id = ${id}`);
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "production_plan", entityId: id, action: "cancelled", changes: { cancelled } });
      return { cancelled };
    });
    revalidatePath("/manufacturing/plans"); revalidatePath(`/manufacturing/plans/${id}`); revalidatePath("/manufacturing/productions"); revalidatePath("/purchases");
    return res;
  },
});

/** End a plan early: what is left is dropped and its materials are no longer held. */
export const closePlan = action({
  schema: idSchema, permission: "mfg_planning.cancel",
  run: async ({ id }, session) => {
    const db = await getDb();
    await db.transaction(async (tx) => {
      const p = await lockPlan(tx, session, id);
      if (p.status !== "approved" && p.status !== "in_production") throw new AppError("Only an open plan can be closed");
      await tx.execute(sql`update production_plans set status = 'done', closed_at = now(), updated_at = now() where id = ${id}`);
      await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "production_plan", entityId: id, action: "closed" });
    });
    revalidatePath(`/manufacturing/plans/${id}`); revalidatePath("/manufacturing/plans");
    return { id };
  },
});

export const deletePlan = action({
  schema: idSchema, permission: "mfg_planning.delete",
  run: async ({ id }, session) => {
    const db = await getDb();
    await db.transaction(async (tx) => {
      const p = await lockPlan(tx, session, id);
      if (p.status !== "draft") throw new AppError("Only a draft plan can be deleted — cancel an approved one");
      await tx.execute(sql`update production_plans set deleted_at = now() where id = ${id}`);
      await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "production_plan", entityId: id, action: "deleted", changes: { planNo: p.plan_no } });
    });
    revalidatePath("/manufacturing/plans");
    return { id };
  },
});

// ------------------------------------------------------------------ Make: draft productions from the steps

export const makeFromPlan = action({
  schema: idSchema.extend({ stepKeys: z.array(z.string()).nullable().default(null) }), permission: "mfg_planning.convert",
  run: async ({ id, stepKeys }, session) => {
    if (!can(session, "manufacturing.production.create")) throw new ForbiddenError("manufacturing.production.create");
    const db = await getDb(); const bid = session.business!.id;
    const res = await db.transaction(async (tx) => {
      const p = await lockPlan(tx, session, id);
      if (p.status !== "approved" && p.status !== "in_production") throw new AppError("Approve the plan first");
      if (!p.snapshot) throw new AppError("This plan has no worked-out steps — refresh it");
      const have = new Set((await liveLinks(tx, id)).filter((l) => l.kind === "production").map((l) => l.step_key));
      const { recipes } = await loadRecipes(tx, bid);
      const made: Array<{ id: number; step: string }> = [];
      // deepest first, so the semi-finished batches come before the ones that use them
      for (const st of [...p.snapshot.steps].sort((a, b) => b.level - a.level)) {
        if (have.has(st.key) || (stepKeys && !stepKeys.includes(st.key))) continue;
        const docId = await draftProductionTx(tx, session, { planId: id, planNo: p.plan_no, locationId: Number(p.location_id), step: st, costAllocation: recipes.get(st.recipeId)?.costAllocation ?? "manual_percent" });
        await tx.insert(s.productionPlanLinks).values({ planId: id, documentId: docId, kind: "production", stepKey: st.key });
        made.push({ id: docId, step: st.name });
      }
      if (!made.length) throw new AppError(stepKeys ? "That step already has its production" : "Every step already has its production");
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "production_plan", entityId: id, action: "made", changes: { productions: made.map((m) => m.id) } });
      return { made };
    });
    revalidatePath(`/manufacturing/plans/${id}`); revalidatePath("/manufacturing/productions");
    return res;
  },
});

/** A draft production for one step, written the way the production form saves a draft (manufacturing.ts saveProduction). */
async function draftProductionTx(tx: Tx, session: Session, p: { planId: number; planNo: string; locationId: number; step: CalcStep; costAllocation: string }) {
  const st = p.step;
  const outputs = [...st.outputs].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  const primary = outputs.find((o) => o.isPrimary) ?? outputs[0]!;
  const [doc] = await tx.insert(s.documents).values({
    publicId: ulid(), businessId: session.business!.id, locationId: p.locationId, type: "production", status: "draft", docNo: null, docDate: new Date(),
    notes: `From plan ${p.planNo}: ${st.kind === "semi" ? "make" : ""} ${st.quantity} ${st.unit} ${st.name}`.replace(/\s+/g, " ").trim(), createdBy: session.user.id,
    meta: { recipeId: st.recipeId, recipeName: st.recipeName, batchMultiplier: Number(st.multiplier), productionCostType: st.productionCostType, productionCost: Number(st.productionCost),
      costAllocation: p.costAllocation, primaryVariationId: primary.variationId, recordCostExpense: false, planId: p.planId, planNo: p.planNo, planStep: st.key },
  }).returning({ id: s.documents.id });
  let n = 1;
  for (const o of outputs) await tx.insert(s.documentLines).values({ documentId: doc!.id, lineNo: n++, productId: o.productId, variationId: o.variationId, quantity: o.quantity, expectedQty: o.quantity,
    wastedQty: "0", costSharePercent: o.costSharePercent, isOutput: true });
  for (const i of st.ingredients) await tx.insert(s.documentLines).values({ documentId: doc!.id, lineNo: n++, productId: i.productId, variationId: i.variationId, quantity: i.quantity, isOutput: false, recipeGroupId: i.groupId });
  await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "production", entityId: doc!.id, action: "draft_created", changes: { plan: p.planNo, step: st.key } });
  return doc!.id;
}

// ------------------------------------------------------------------ the plan as it stands now

/** Materials of an open plan right now: what its unfinished steps need vs free stock, other plans, orders and what it still makes. */
async function liveMaterials(db: Pick<Tx, "execute">, session: Session, plan: { id: number; location_id: number; due_date: string | null; snapshot: PlanSnapshot }, finished: (k: string) => boolean) {
  const bid = session.business!.id; const st = planSettings(session);
  const [stock, held, onOrder, cost] = await Promise.all([loadStock(db, bid, plan.location_id), loadHeld(db, bid, plan.location_id, plan.id),
    st.countOnOrder ? loadOnOrder(db, bid, plan.location_id, plan.due_date) : Promise.resolve(new Map<number, Decimal>()), loadCosts(db, bid, plan.location_id)]);
  const need = remainingNeeds(plan.snapshot.steps, finished);
  const pendingMake = new Map<number, Decimal>();
  for (const x of plan.snapshot.steps) if (x.kind === "semi" && !finished(x.key)) pendingMake.set(x.variationId, (pendingMake.get(x.variationId) ?? new Decimal(0)).plus(D(x.quantity)));
  const meta = new Map(plan.snapshot.materials.map((m) => [m.variationId, m]));
  const rows = plan.snapshot.materials.map((m) => {
    const v = m.variationId, n = need.get(v) ?? new Decimal(0);
    const free = Decimal.max(0, D(stock.get(v)).minus(D(held.get(v))));
    const make = pendingMake.get(v) ?? null;
    const short = Decimal.max(0, n.minus(free).minus(D(onOrder.get(v))).minus(make ?? 0));
    return { ...meta.get(v)!, needed: s4(n), inStock: s4(D(stock.get(v))), held: s4(D(held.get(v))), onOrder: s4(D(onOrder.get(v))), free: s4(free), short: s4(short),
      make: make ? s4(make) : null, estCost: make ? null : n.mul(D(cost.get(v))).toDecimalPlaces(2).toString() };
  });
  return rows.sort((a, b) => Number(D(b.short).gt(0)) - Number(D(a.short).gt(0)) || a.name.localeCompare(b.name));
}

export async function getPlan(id: number, session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [p] = await db.execute<{ id: number; plan_no: string; status: string; location_id: number; location_name: string; plan_date: string; due_date: string | null; whole_batches: boolean; make_semi_finished: boolean;
    notes: string | null; snapshot: PlanSnapshot | null; approved_at: string | null; approved_by: string | null; created_by: string | null; created_at: string; closed_at: string | null }>(sql`
    select p.id, p.plan_no, p.status, p.location_id, l.name as location_name, p.plan_date::text, p.due_date::text, p.whole_batches, p.make_semi_finished, p.notes, p.snapshot,
      p.approved_at, trim(concat(au.first_name, ' ', au.last_name)) as approved_by, trim(concat(cu.first_name, ' ', cu.last_name)) as created_by, p.created_at, p.closed_at
    from production_plans p join locations l on l.id = p.location_id left join users au on au.id = p.approved_by left join users cu on cu.id = p.created_by
    where p.id = ${id} and p.business_id = ${bid} and p.deleted_at is null`);
  if (!p || !inMyLocations(session, Number(p.location_id))) return null;
  const plan = { ...p, id: Number(p.id), location_id: Number(p.location_id), snapshot: await localSnapshot(db, p.snapshot) };
  const targets = await db.execute<{ id: number; uid: string; variation_id: number; product_id: number; recipe_id: number | null; recipe_name: string | null; quantity: string; due_date: string | null; source: string; pname: string; vname: string; unit: string | null }>(sql`
    select t.id, t.uid::text as uid, t.variation_id, t.product_id, t.recipe_id, r.name as recipe_name, t.quantity::text, t.due_date::text, t.source, pr.name as pname, v.name as vname, u.short_name as unit
    from production_plan_targets t join products pr on pr.id = t.product_id join variations v on v.id = t.variation_id left join units u on u.id = pr.unit_id left join recipes r on r.id = t.recipe_id
    where t.plan_id = ${id} order by t.sort_order, t.id`);
  const links = await db.execute<{ target_id: number; document_line_id: number; quantity: string; doc_id: number; doc_no: string | null; contact: string | null }>(sql`
    select tl.target_id, tl.document_line_id, tl.quantity::text, d.id as doc_id, d.doc_no, c.display_name as contact
    from production_plan_target_links tl join production_plan_targets t on t.id = tl.target_id join document_lines dl on dl.id = tl.document_line_id join documents d on d.id = dl.document_id left join contacts c on c.id = d.contact_id
    where t.plan_id = ${id}`);
  const docs = await db.execute<{ id: number; kind: string; step_key: string | null; doc_no: string | null; status: string; doc_date: string; grand_total: string; contact: string | null; expected_at: string | null }>(sql`
    select d.id, pl.kind, pl.step_key, d.doc_no, d.status, d.doc_date, d.grand_total::text, c.display_name as contact, d.expected_at::text
    from production_plan_links pl join documents d on d.id = pl.document_id left join contacts c on c.id = d.contact_id where pl.plan_id = ${id} order by d.id`);
  const progress = new Map((await targetProgress(db, id)).map((t) => [Number(t.id), t.made]));
  const finalSteps = new Set(docs.filter((d) => d.kind === "production" && d.status === "final").map((d) => d.step_key));
  const finished = (k: string) => finalSteps.has(k);

  let steps: CalcStep[] = [], materials: CalcResult["materials"] = [], estTotal: string | null = null, warnings: string[] = [], calcError: string | null = null;
  if (plan.status === "draft") {
    try {
      const world = await loadWorld(db, session, { locationId: plan.location_id, dueDate: plan.due_date, excludePlanId: id });
      const r = calc(world, await namedTargets(world, targets.map((t) => ({ key: t.uid, variationId: Number(t.variation_id), recipeId: t.recipe_id == null ? null : Number(t.recipe_id), quantity: t.quantity }))),
        { wholeBatches: plan.whole_batches, makeSemiFinished: plan.make_semi_finished });
      ({ steps, materials, estTotal, warnings } = r);
    } catch (e) { if (e instanceof PlanCalcError || e instanceof AppError) calcError = e.message; else throw e; }
  } else if (plan.snapshot) {
    steps = plan.snapshot.steps; estTotal = plan.snapshot.estTotal; warnings = plan.snapshot.warnings ?? [];
    materials = plan.status === "approved" || plan.status === "in_production" ? await liveMaterials(db, session, { ...plan, snapshot: plan.snapshot }, finished) : plan.snapshot.materials;
  }
  const costed = stripCost(session, { steps, materials, estTotal });
  return {
    ...plan,
    targets: targets.map((t) => ({ id: Number(t.id), variationId: Number(t.variation_id), productId: Number(t.product_id), recipeId: t.recipe_id == null ? null : Number(t.recipe_id), recipeName: t.recipe_name,
      name: label(t.pname, t.vname), unit: t.unit ?? "", quantity: t.quantity, dueDate: t.due_date, source: t.source, made: progress.get(Number(t.id)) ?? "0",
      links: links.filter((l) => Number(l.target_id) === Number(t.id)).map((l) => ({ documentLineId: Number(l.document_line_id), quantity: l.quantity, docId: Number(l.doc_id), docNo: l.doc_no, contact: l.contact })) })),
    docs: docs.map((d) => ({ ...d, id: Number(d.id) })),
    steps: costed.steps.map((x) => ({ ...x, productions: docs.filter((d) => d.kind === "production" && d.step_key === x.key && d.status !== "cancelled").map((d) => ({ id: Number(d.id), docNo: d.doc_no, status: d.status })),
      ready: x.ingredients.every((i) => { const m = materials.find((mm) => mm.variationId === i.variationId); return !m || (D(m.short).lte(0) && !steps.some((st) => st.kind === "semi" && st.variationId === i.variationId && !finished(st.key))); }) })),
    materials: costed.materials, estTotal: costed.estTotal, warnings, calcError,
  };
}

// ------------------------------------------------------------------ list

export async function listPlans(session: Session, f: { tab?: string; q?: string; page?: number; pageSize?: number } = {}) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const page = Math.max(1, f.page ?? 1), pageSize = f.pageSize ?? 30;
  const tab = f.tab ?? "open";
  const statusSql = tab === "open" ? sql`p.status in ('draft', 'approved', 'in_production')` : tab === "all" ? sql`true` : sql`p.status = ${tab}`;
  const q = f.q?.trim();
  const where = sql`p.business_id = ${bid} and p.deleted_at is null and ${statusSql} and ${myLocationsSql(session, "p.location_id")}
    ${q ? sql`and (p.plan_no ilike ${`%${q}%`} or exists (select 1 from production_plan_targets t join products pr on pr.id = t.product_id where t.plan_id = p.id and pr.name ilike ${`%${q}%`}))` : sql``}`;
  const rows = await db.execute<{ id: number; plan_no: string; plan_date: string; due_date: string | null; status: string; location_name: string; first_target: string | null; targets: number; planned: string; made: string; est_total: string | null; short_count: number | null }>(sql`
    select p.id, p.plan_no, p.plan_date::text, p.due_date::text, p.status, l.name as location_name,
      (select pr.name || ' ' || trim(to_char(t.quantity, 'FM999999990.####')) || coalesce(' ' || u.short_name, '') from production_plan_targets t join products pr on pr.id = t.product_id left join units u on u.id = pr.unit_id where t.plan_id = p.id order by t.sort_order, t.id limit 1) as first_target,
      (select count(*)::int from production_plan_targets t where t.plan_id = p.id) as targets,
      (select coalesce(sum(t.quantity), 0)::text from production_plan_targets t where t.plan_id = p.id) as planned,
      (select coalesce(sum(dl.quantity * dl.unit_multiplier), 0)::text from production_plan_links pl join documents d on d.id = pl.document_id
         join production_plan_targets t on 't:' || t.uid::text = pl.step_key and t.plan_id = p.id
         join document_lines dl on dl.document_id = d.id and dl.is_output and dl.variation_id = t.variation_id
       where pl.plan_id = p.id and pl.kind = 'production' and d.status = 'final') as made,
      p.snapshot ->> 'estTotal' as est_total,
      (select count(*)::int from jsonb_array_elements(coalesce(p.snapshot -> 'materials', '[]'::jsonb)) m where (m ->> 'short')::numeric > 0) as short_count
    from production_plans p join locations l on l.id = p.location_id
    where ${where} order by p.id desc limit ${pageSize} offset ${(page - 1) * pageSize}`);
  const [tot] = await db.execute<{ n: number }>(sql`select count(*)::int as n from production_plans p where ${where}`);
  const showCost = can(session, "manufacturing.recipe.view_cost");
  const day = today(session);
  return {
    rows: rows.map((r) => ({ ...r, id: Number(r.id), est_total: showCost ? r.est_total : null, late: !!r.due_date && r.due_date < day && ["approved", "in_production", "draft"].includes(r.status),
      progress: D(r.planned).gt(0) ? Math.min(100, D(r.made).div(D(r.planned)).mul(100).toNumber()) : 0 })),
    total: Number(tot?.n ?? 0), page, pageSize,
  };
}

// ------------------------------------------------------------------ Buy shortages

export async function buyPreviewAction(id: number) {
  const session = await requirePermission("mfg_planning.convert");
  const plan = await getPlan(id, session);
  if (!plan) throw new AppError("Plan not found");
  const short = plan.materials.filter((m) => D(m.short).gt(0));
  const db = await getDb(); const bid = session.business!.id;
  const ids = short.map((m) => m.variationId);
  const last = ids.length ? await db.execute<{ variation_id: number; contact_id: number; price: string }>(sql`
    select distinct on (dl.variation_id) dl.variation_id, d.contact_id, (dl.unit_price_exc / nullif(dl.unit_multiplier, 0))::text as price
    from document_lines dl join documents d on d.id = dl.document_id
    where d.business_id = ${bid} and d.type = 'purchase' and d.status <> 'cancelled' and d.contact_id is not null and dl.variation_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
    order by dl.variation_id, d.doc_date desc, d.id desc`) : [];
  const reorder = ids.length ? await db.execute<{ id: number; rq: string | null; price: string | null }>(sql`
    select v.id, p.reorder_quantity::text as rq, v.purchase_price_exc::text as price from variations v join products p on p.id = v.product_id where v.id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`) : [];
  const lastBy = new Map(last.map((r) => [Number(r.variation_id), r])); const rqBy = new Map(reorder.map((r) => [Number(r.id), r]));
  const st = planSettings(session);
  const suppliers = await partyOptions(session, "supplier", { limit: 100, ids: last.map((r) => Number(r.contact_id)) });
  const showCost = can(session, "product.view_purchase_price");
  return {
    planNo: plan.plan_no, dueDate: plan.due_date, billRequired: supplierBillRule(session.business!.settings).required,
    suppliers: suppliers.map((c) => ({ id: c.id, name: c.name })),
    lines: short.map((m) => {
      const l = lastBy.get(m.variationId), rq = D(rqBy.get(m.variationId)?.rq);
      let q = D(m.short);
      if (st.roundToOrderQty && rq.gt(0)) q = q.div(rq).ceil().mul(rq);
      return { variationId: m.variationId, name: m.name, unit: m.unit, short: m.short, quantity: q.toString(), contactId: l ? Number(l.contact_id) : null,
        unitPrice: showCost ? D(l?.price ?? rqBy.get(m.variationId)?.price).toDecimalPlaces(2).toString() : "" };
    }),
  };
}

export const buyShortages = action({
  schema: idSchema.extend({ lines: z.array(z.object({ variationId: z.coerce.number().int(), contactId: z.coerce.number({ message: "Pick a supplier for every line" }).int().positive("Pick a supplier for every line"), quantity: z.coerce.number().positive(), unitPrice: z.coerce.number().min(0) })).min(1, "Nothing to buy"),
    /** supplier's bill no. per supplier (contact id), when Settings › Business › Purchases makes it required */
    refs: z.record(z.string(), z.string().trim()).default({}) }),
  permission: "mfg_planning.convert",
  run: async ({ id, lines, refs }, session) => {
    if (!can(session, "purchase.create")) throw new ForbiddenError("purchase.create");
    const db = await getDb(); const bid = session.business!.id;
    const res = await db.transaction(async (tx) => {
      const p = await lockPlan(tx, session, id);
      if (p.status !== "approved" && p.status !== "in_production") throw new AppError("Approve the plan first");
      const groups = new Map<number, typeof lines>();
      for (const l of lines) groups.set(l.contactId, [...(groups.get(l.contactId) ?? []), l]);
      const made: Array<{ id: number; docNo: string | null }> = [];
      const docDate = today(session);
      for (const [contactId, ls] of groups) {
        const saved = await createPurchaseTx(tx as never, session, {
          contactId, locationId: Number(p.location_id), docDate, expectedAt: p.due_date ? (dayBefore(p.due_date) < docDate ? docDate : dayBefore(p.due_date)) : null,
          referenceNo: refs[String(contactId)] || null, notes: `From production plan ${p.plan_no}`, discountType: null, discountValue: 0, shippingCharges: 0, otherCharges: [], receiveNow: false,
          lines: ls.map((l) => ({ variationId: l.variationId, description: null, quantity: l.quantity, unitPrice: l.unitPrice, priceMode: "exclusive" as const, discountType: null, discountValue: 0, taxCategoryId: null, sellPriceInc: null, note: null })),
        }, { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        await tx.insert(s.productionPlanLinks).values({ planId: id, documentId: saved.id, kind: "purchase" });
        made.push({ id: saved.id, docNo: saved.docNo });
      }
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "production_plan", entityId: id, action: "bought", changes: { purchases: made.map((m) => m.docNo) } });
      return { made };
    });
    revalidatePath(`/manufacturing/plans/${id}`); revalidatePath("/purchases");
    return res;
  },
});

// ------------------------------------------------------------------ where targets come from

/** Open sales orders at the location for products a recipe makes, short of stock. */
export async function salesOrderDemandAction(locationId: number) {
  const session = await requirePermission("mfg_planning.create");
  if (!inMyLocations(session, locationId)) return [];
  const db = await getDb(); const bid = session.business!.id;
  const { defaultRecipe } = await loadRecipes(db, bid);
  const ids = [...defaultRecipe.keys()];
  if (!ids.length) return [];
  const rows = await db.execute<{ line_id: number; doc_id: number; doc_no: string | null; promised_at: string | null; contact: string | null; variation_id: number; pname: string; vname: string; unit: string | null; qty: string }>(sql`
    select dl.id as line_id, d.id as doc_id, d.doc_no, d.promised_at, c.display_name as contact, dl.variation_id, p.name as pname, v.name as vname, u.short_name as unit,
      greatest(dl.quantity * dl.unit_multiplier - dl.quantity_fulfilled, 0)::text as qty
    from document_lines dl join documents d on d.id = dl.document_id join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id
      left join units u on u.id = p.unit_id left join contacts c on c.id = d.contact_id
    where d.business_id = ${bid} and d.type = 'sales_order' and d.status = 'confirmed' and d.location_id = ${locationId}
      and dl.variation_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
      and not exists (select 1 from production_plan_target_links tl join production_plan_targets t on t.id = tl.target_id join production_plans pp on pp.id = t.plan_id
        where tl.document_line_id = dl.id and pp.status <> 'cancelled' and pp.deleted_at is null)
    order by d.promised_at nulls last, d.id`);
  const stock = await loadStock(db, bid, locationId);
  return rows.filter((r) => D(r.qty).gt(0)).map((r) => ({ lineId: Number(r.line_id), docId: Number(r.doc_id), docNo: r.doc_no, promisedAt: r.promised_at, contact: r.contact, variationId: Number(r.variation_id),
    name: label(r.pname, r.vname), unit: r.unit ?? "", quantity: r.qty, inStock: s4(D(stock.get(Number(r.variation_id)))), recipeId: defaultRecipe.get(Number(r.variation_id)) ?? null }));
}

/** Made products below their reorder level at the location. */
export async function lowStockDemandAction(locationId: number) {
  const session = await requirePermission("mfg_planning.create");
  if (!inMyLocations(session, locationId)) return [];
  const db = await getDb(); const bid = session.business!.id;
  const { defaultRecipe } = await loadRecipes(db, bid);
  const ids = [...defaultRecipe.keys()];
  if (!ids.length) return [];
  const rows = await db.execute<{ variation_id: number; pname: string; vname: string; unit: string | null; level: string; rq: string | null; q: string }>(sql`
    select v.id as variation_id, p.name as pname, v.name as vname, u.short_name as unit, coalesce(pl.reorder_level, p.reorder_level)::text as level, coalesce(pl.reorder_quantity, p.reorder_quantity)::text as rq,
      coalesce(sl.qty_on_hand - sl.qty_reserved, 0)::text as q
    from variations v join products p on p.id = v.product_id left join units u on u.id = p.unit_id
      left join product_locations pl on pl.product_id = p.id and pl.location_id = ${locationId}
      left join stock_levels sl on sl.variation_id = v.id and sl.location_id = ${locationId}
    where v.business_id = ${bid} and v.id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) and coalesce(pl.reorder_level, p.reorder_level) is not null
      and coalesce(sl.qty_on_hand - sl.qty_reserved, 0) < coalesce(pl.reorder_level, p.reorder_level)
    order by p.name`);
  return rows.map((r) => {
    const gap = D(r.level).minus(D(r.q)); const rq = D(r.rq);
    return { variationId: Number(r.variation_id), name: label(r.pname, r.vname), unit: r.unit ?? "", inStock: s4(D(r.q)), level: s4(D(r.level)), quantity: s4(rq.gt(gap) ? rq : gap), recipeId: defaultRecipe.get(Number(r.variation_id)) ?? null };
  });
}

/** Average daily sales × days to cover − free stock, for products a recipe makes. */
export async function forecastDemandAction(locationId: number, days?: number, cover?: number) {
  const session = await requirePermission("mfg_planning.create");
  if (!inMyLocations(session, locationId)) return [];
  const st = planSettings(session);
  const n = Math.min(365, Math.max(1, Math.round(days ?? st.forecastDays))), c = Math.min(120, Math.max(1, Math.round(cover ?? st.coverDays)));
  const db = await getDb(); const bid = session.business!.id;
  const { defaultRecipe } = await loadRecipes(db, bid);
  const ids = [...defaultRecipe.keys()];
  if (!ids.length) return [];
  const rows = await db.execute<{ variation_id: number; pname: string; vname: string; unit: string | null; sold: string }>(sql`
    select dl.variation_id, p.name as pname, v.name as vname, u.short_name as unit, sum(dl.quantity * dl.unit_multiplier)::text as sold
    from document_lines dl join documents d on d.id = dl.document_id join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id left join units u on u.id = p.unit_id
    where d.business_id = ${bid} and d.type = 'sale' and d.status = 'final' and d.location_id = ${locationId} and d.doc_date >= now() - make_interval(days => ${n})
      and dl.variation_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
    group by dl.variation_id, p.name, v.name, u.short_name`);
  const stock = await loadStock(db, bid, locationId);
  return rows.map((r) => {
    const perDay = D(r.sold).div(n); const want = perDay.mul(c).minus(D(stock.get(Number(r.variation_id)))).toDecimalPlaces(2, Decimal.ROUND_UP);
    return { variationId: Number(r.variation_id), name: label(r.pname, r.vname), unit: r.unit ?? "", perDay: perDay.toDecimalPlaces(2).toString(), inStock: s4(D(stock.get(Number(r.variation_id)))), quantity: want.toString(), days: n, cover: c, recipeId: defaultRecipe.get(Number(r.variation_id)) ?? null };
  }).filter((r) => D(r.quantity).gt(0)).sort((a, b) => a.name.localeCompare(b.name));
}

/** What can I make? from `qty` of one material, the other ingredients limited by free stock at the location. */
export async function whatCanIMakeAction(variationId: number, qty: number, locationId: number) {
  const session = await requirePermission("mfg_planning.view");
  if (!inMyLocations(session, locationId) || !(qty > 0)) return { rows: [], inStock: "0" };
  const db = await getDb(); const bid = session.business!.id;
  const [{ recipes }, stock, held] = await Promise.all([loadRecipes(db, bid), loadStock(db, bid, locationId), loadHeld(db, bid, locationId, null)]);
  const free = new Map<number, Decimal>();
  for (const [v, q] of stock) free.set(v, Decimal.max(0, q.minus(held.get(v) ?? 0)));
  return { rows: whatCanIMake(variationId, qty, [...recipes.values()], free), inStock: s4(D(stock.get(variationId))) };
}

/** Plans a product is in (product page › Recipes): open plans that make it or need it. */
export async function openPlansForProduct(session: Session, productId: number) {
  assertServerSession(session);
  if (!can(session, "mfg_planning.view")) return [];
  const db = await getDb(); const bid = session.business!.id;
  const rows = await db.execute<{ id: number; plan_no: string; status: string; due_date: string | null; snapshot: PlanSnapshot | null }>(sql`
    select p.id, p.plan_no, p.status, p.due_date::text, p.snapshot from production_plans p
    where p.business_id = ${bid} and p.deleted_at is null and p.status in ('draft', 'approved', 'in_production') and ${myLocationsSql(session, "p.location_id")}
      and (exists (select 1 from production_plan_targets t where t.plan_id = p.id and t.product_id = ${productId})
        or exists (select 1 from jsonb_each_text(coalesce(p.snapshot -> 'uids' -> 'p', '{}'::jsonb)) e where e.value = (select pr.uid::text from products pr where pr.id = ${productId})))
    order by p.due_date nulls last, p.id desc limit 20`);
  const out = [];
  for (const r of rows) {
    const snap = await localSnapshot(db, r.snapshot);
    out.push({ id: Number(r.id), planNo: r.plan_no, status: r.status, dueDate: r.due_date,
      needs: snap?.materials.filter((m) => m.productId === productId).reduce((a, m) => a.plus(D(m.needed)), new Decimal(0)).toString() ?? null });
  }
  return out;
}
