import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { inMyLocations, myLocationsWhere } from "@/lib/auth/locations";
import { AppError } from "@/lib/errors";
import { localDate } from "@/lib/reports/range";
import { TARGET_INFO, TARGET_METRICS, addMonths, standingTarget, targetMetricsOn, withTargets, type BranchTargets, type TargetMetric } from "@/lib/branch-targets";
import { repairSettings } from "./repair-settings";
import type { Tx } from "./stock";

/**
 * Branch targets (docs/modules/branches.md §Targets): `location.targets` sets them, for the branches the person is given,
 * from the location form (the usual monthly target) or the grid at /settings/locations/targets (any month).
 */
export const thisMonth = (session: Session) => localDate(session.business!.timeZone ?? "Asia/Kolkata").slice(0, 7);
const MAX = 1e12;

/** A typed target → what is kept: two decimals, whole jobs, empty or 0 = no target. */
export function targetValue(metric: TargetMetric, v: unknown, field: string): string | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > MAX) throw new AppError("Enter a number, 0 or more", field);
  if (TARGET_INFO[metric].count && !Number.isInteger(n)) throw new AppError("Whole jobs only", field);
  return n === 0 ? null : new Decimal(String(v)).toFixed(TARGET_INFO[metric].count ? 0 : 2);
}

// ── the location form (lib/crud/configs) ──
export const targetField = (m: TargetMetric) => `target_${m}`;
export function targetsToForm(row: Record<string, unknown>, session: Session) {
  const t = row.targets as BranchTargets | null, now = thisMonth(session);
  return { ...row, ...Object.fromEntries(TARGET_METRICS.map((m) => { const v = standingTarget(t, m, now); return [targetField(m), v && new Decimal(v).toString()]; })) };
}
/** Turns the form's target boxes into `targets`, inside the save's transaction. Boxes the person was not shown are ignored. */
export async function targetsFromForm(tx: Tx, session: Session, id: number | null, values: Record<string, unknown>) {
  const typed = Object.fromEntries(TARGET_METRICS.map((m) => [m, values[targetField(m)]]));
  for (const m of TARGET_METRICS) delete values[targetField(m)];
  if (!can(session, "location.targets") || (id !== null && !inMyLocations(session, id))) return;
  const next = Object.fromEntries(targetMetricsOn(session.business?.enabledModules).map((m) => [m, targetValue(m, typed[m], targetField(m))]));
  const [row] = id === null ? [] : await tx.select({ targets: s.locations.targets }).from(s.locations).where(and(eq(s.locations.id, id), eq(s.locations.businessId, session.business!.id))).for("update");
  values.targets = withTargets(row?.targets, null, next, thisMonth(session));
}

// ── the grid ──
const MONTH = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const saveTargetsSchema = z.object({
  /** null = every month from now on */ month: MONTH.nullable(),
  rows: z.array(z.object({ id: z.coerce.number().int().positive(), values: z.record(z.string(), z.union([z.string(), z.number(), z.null()])) })).min(1).max(500),
});

/** The months that can have a target of their own: last month to a year ahead. */
export const targetMonths = (session: Session) => Array.from({ length: 14 }, (_, i) => addMonths(thisMonth(session), i - 1));

export async function branchTargets(session: Session) {
  if (!can(session, "location.targets")) throw new ForbiddenError("location.targets");
  const db = await getDb();
  return db.select({ id: s.locations.id, name: s.locations.name, targets: s.locations.targets }).from(s.locations)
    .where(and(eq(s.locations.businessId, session.business!.id), isNull(s.locations.deletedAt), eq(s.locations.isActive, true), myLocationsWhere(session, s.locations.id))).orderBy(s.locations.name, s.locations.id);
}

export async function saveTargetsTx(tx: Tx, session: Session, input: z.infer<typeof saveTargetsSchema>) {
  if (!can(session, "location.targets")) throw new ForbiddenError("location.targets");
  if (input.month !== null && !targetMonths(session).includes(input.month)) throw new AppError("Pick a month from the list", "month");
  const ids = [...new Set(input.rows.map((r) => r.id))], bid = session.business!.id, now = thisMonth(session);
  if (ids.length !== input.rows.length) throw new AppError("A branch is in the list twice");
  const locs = await tx.select({ id: s.locations.id, targets: s.locations.targets }).from(s.locations)
    .where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt), inArray(s.locations.id, ids))).orderBy(s.locations.id).for("update");
  if (locs.length !== ids.length || ids.some((id) => !inMyLocations(session, id))) throw new AppError("Branch not found");
  const on = targetMetricsOn(session.business?.enabledModules);
  let changed = 0;
  for (const l of locs) {
    const typed = input.rows.find((r) => r.id === Number(l.id))!.values;
    const values = Object.fromEntries(on.filter((m) => m in typed).map((m) => [m, targetValue(m, typed[m], `${l.id}.${m}`)]));
    const next = withTargets(l.targets, input.month, values, now);
    if (same(next, l.targets)) continue;
    await tx.update(s.locations).set({ targets: next, updatedAt: sql`now()` }).where(eq(s.locations.id, l.id));
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "locations", entityId: Number(l.id), action: "updated", changes: { targets: { month: input.month ?? `from ${now}`, ...values } } });
    changed++;
  }
  return { changed };
}
// ── repair time (modules/repair.md §Repair time): one rule for every branch, kept with the repair settings ──
const timeRow = z.object({ days: z.coerce.number({ message: "Enter the days" }).int("Whole days only").min(1, "At least 1 day").max(365, "At most 365 days"), pct: z.coerce.number({ message: "Enter the %" }).int("Whole % only").min(1, "At least 1%").max(100, "At most 100%") });
export const saveTimeTargetsSchema = z.object({ targets: z.array(timeRow).length(2) })
  .refine((v) => v.targets[0]!.days < v.targets[1]!.days, { message: "The second target needs more days than the first", path: ["targets", 1, "days"] });

/** One rule for every branch, so only for someone who has every branch. */
export const canSetTimeTargets = (session: Session) => !!session.business?.enabledModules?.repair && can(session, "location.targets") && can(session, "location.access_all");

export async function saveTimeTargetsTx(tx: Tx, session: Session, input: z.infer<typeof saveTimeTargetsSchema>) {
  if (!can(session, "location.targets")) throw new ForbiddenError("location.targets");
  if (!can(session, "location.access_all")) throw new ForbiddenError("location.access_all");
  if (!session.business!.enabledModules?.repair) throw new AppError("The Repair module is off");
  const bid = session.business!.id;
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  const was = repairSettings(b?.settings).timeTargets, next = input.targets.map((t) => ({ days: t.days, pct: t.pct }));
  if (JSON.stringify(was) === JSON.stringify(next)) return { changed: false };
  // only this key: the rest of Settings › Repair stays exactly as it was saved
  await tx.execute(sql`update businesses set settings = jsonb_set(jsonb_set(coalesce(settings, '{}'::jsonb), '{repair}', coalesce(settings -> 'repair', '{}'::jsonb)), '{repair,timeTargets}', ${JSON.stringify(next)}::jsonb), updated_at = now() where id = ${bid}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "repair_time_targets", changes: { from: was, to: next } });
  return { changed: true };
}

/** Same targets, whatever order the database gives the keys back in. */
const flat = (t: BranchTargets | null | undefined) => (["from", "only"] as const).flatMap((k) => Object.entries(t?.[k] ?? {}).flatMap(([mo, v]) => Object.entries(v).map(([m, x]) => `${k}|${mo}|${m}|${x ?? ""}`))).sort().join("\n");
const same = (a: BranchTargets, b: BranchTargets | null | undefined) => flat(a) === flat(b);
