import "server-only";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { PART_REQUEST_STATUSES, type RepairPickup } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { lockJob, assertJobOpen, logJobEvent, changeStatus, canMove, repairScopeSql } from "./repair";

/**
 * Repair extras (docs/30 §2, slice E): technician time log, parts to order and pickup & drop. Each writes a line on the
 * job's timeline; parts to order move the job into / out of "Waiting for parts".
 */
const optText = (n: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(n).nullable().default(null));
const jobId = z.coerce.number().int().positive();

// ───────────────────────────── time log ─────────────────────────────
export const timerSchema = z.object({ jobId, note: optText(200) });

/** Start my clock on this job; a clock running on another job stops first (one running clock per person). */
export async function startTimer(tx: Tx, session: Session, input: z.infer<typeof timerSchema>) {
  const bid = session.business!.id; const me = session.user.id;
  const job = await lockJob(tx, session, input.jobId);
  assertJobOpen(job);
  const running = await tx.select({ id: s.repairTimeLogs.id, jobId: s.repairTimeLogs.jobId }).from(s.repairTimeLogs)
    .where(and(eq(s.repairTimeLogs.businessId, bid), eq(s.repairTimeLogs.userId, me), isNull(s.repairTimeLogs.endedAt))).for("update");
  if (running.some((r) => r.jobId === job.id)) return { running: true, stoppedJobId: null };
  let stoppedJobId: number | null = null;
  for (const r of running) { await tx.update(s.repairTimeLogs).set({ endedAt: new Date() }).where(eq(s.repairTimeLogs.id, r.id)); stoppedJobId = r.jobId; }
  await tx.insert(s.repairTimeLogs).values({ businessId: bid, jobId: job.id, userId: me, note: input.note });
  await logJobEvent(tx, session, job, null, `Started work${input.note ? ` — ${input.note}` : ""}`);
  return { running: true, stoppedJobId };
}

export async function stopTimer(tx: Tx, session: Session, input: z.infer<typeof timerSchema>) {
  const bid = session.business!.id; const me = session.user.id;
  const job = await lockJob(tx, session, input.jobId);
  const [r] = await tx.update(s.repairTimeLogs).set({ endedAt: new Date(), ...(input.note ? { note: input.note } : {}) })
    .where(and(eq(s.repairTimeLogs.businessId, bid), eq(s.repairTimeLogs.jobId, job.id), eq(s.repairTimeLogs.userId, me), isNull(s.repairTimeLogs.endedAt)))
    .returning({ startedAt: s.repairTimeLogs.startedAt, endedAt: s.repairTimeLogs.endedAt });
  if (!r) throw new AppError("Your clock isn't running on this job", undefined, "CONFLICT");
  const mins = Math.max(1, Math.round((r.endedAt!.getTime() - r.startedAt.getTime()) / 60000));
  await logJobEvent(tx, session, job, null, `Stopped work · ${minutesText(mins)}${input.note ? ` — ${input.note}` : ""}`);
  return { minutes: mins };
}

export const minutesText = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`);

/** The job's time: rows (newest first), total minutes per person and whether my clock runs here. */
export async function jobTimes(tx: Tx, session: Session, jobIdIn: number) {
  const rows = await tx.select({ id: s.repairTimeLogs.id, userId: s.repairTimeLogs.userId, name: s.users.firstName, startedAt: s.repairTimeLogs.startedAt, endedAt: s.repairTimeLogs.endedAt, note: s.repairTimeLogs.note })
    .from(s.repairTimeLogs).innerJoin(s.users, eq(s.users.id, s.repairTimeLogs.userId))
    .where(and(eq(s.repairTimeLogs.businessId, session.business!.id), eq(s.repairTimeLogs.jobId, jobIdIn))).orderBy(sql`${s.repairTimeLogs.startedAt} desc`).limit(100);
  const now = Date.now();
  const mins = (r: (typeof rows)[number]) => Math.max(0, Math.round(((r.endedAt?.getTime() ?? now) - r.startedAt.getTime()) / 60000));
  const per = new Map<string, number>();
  for (const r of rows) per.set(r.name ?? "—", (per.get(r.name ?? "—") ?? 0) + mins(r));
  return {
    rows: rows.map((r) => ({ id: r.id, name: r.name ?? "—", startedAt: r.startedAt.toISOString(), endedAt: r.endedAt?.toISOString() ?? null, minutes: mins(r), note: r.note })),
    total: rows.reduce((a, r) => a + mins(r), 0),
    perPerson: [...per.entries()].map(([name, minutes]) => ({ name, minutes })),
    mineRunning: rows.some((r) => r.userId === session.user.id && !r.endedAt),
  };
}

// ───────────────────────────── parts to order ─────────────────────────────
export const partRequestSchema = z.object({
  jobId, name: z.string().trim().min(1, "Name the part").max(160), quantity: z.coerce.number().int().min(1).max(999).default(1),
  productId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  supplier: optText(120), note: optText(300), waitForIt: z.boolean().default(true),
});
export const partStatusSchema = z.object({ jobId, requestId: z.coerce.number().int(), status: z.enum(PART_REQUEST_STATUSES), supplier: optText(120) });

/** Ask for a part; with `waitForIt` (default) an open job moves to Waiting for parts. */
export async function requestPart(tx: Tx, session: Session, input: z.infer<typeof partRequestSchema>) {
  const bid = session.business!.id;
  const job = await lockJob(tx, session, input.jobId);
  assertJobOpen(job);
  if (input.productId) {
    const [p] = await tx.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.id, input.productId), eq(s.products.businessId, bid)));
    if (!p) throw new AppError("Product not found", "productId");
  }
  const [r] = await tx.insert(s.repairPartRequests).values({ businessId: bid, jobId: job.id, productId: input.productId, name: input.name, quantity: input.quantity, supplier: input.supplier, note: input.note, requestedBy: session.user.id }).returning({ id: s.repairPartRequests.id });
  await logJobEvent(tx, session, job, null, `Part to order: ${input.quantity} × ${input.name}${input.supplier ? ` (${input.supplier})` : ""}`);
  let status = job.status;
  if (input.waitForIt && job.status !== "waiting_parts" && job.status !== "ready" && canMove(job.status, "waiting_parts")) {
    status = (await changeStatus(tx, session, { jobId: job.id, to: "waiting_parts", note: `Waiting for ${input.name}` })).status;
  }
  return { id: r!.id, status };
}

/** Ordered / arrived / cancelled. When nothing is left to come and the job waits for parts, it goes back to In progress. */
export async function setPartStatus(tx: Tx, session: Session, input: z.infer<typeof partStatusSchema>) {
  const bid = session.business!.id;
  const job = await lockJob(tx, session, input.jobId);
  const [r] = await tx.select().from(s.repairPartRequests).where(and(eq(s.repairPartRequests.id, input.requestId), eq(s.repairPartRequests.businessId, bid), eq(s.repairPartRequests.jobId, job.id))).for("update");
  if (!r) throw new AppError("Part request not found");
  if (r.status === input.status) return { status: job.status };
  if (r.status === "arrived" || r.status === "cancelled") throw new AppError("This part is already closed", undefined, "CONFLICT");
  await tx.update(s.repairPartRequests).set({
    status: input.status, updatedAt: new Date(), ...(input.supplier ? { supplier: input.supplier } : {}),
    ...(input.status === "ordered" ? { orderedAt: new Date() } : input.status === "arrived" ? { arrivedAt: new Date() } : {}),
  }).where(eq(s.repairPartRequests.id, r.id));
  const word = { requested: "asked again", ordered: "ordered", arrived: "arrived", cancelled: "not needed" }[input.status];
  await logJobEvent(tx, session, job, null, `Part ${word}: ${r.quantity} × ${r.name}`);
  let status = job.status;
  if ((input.status === "arrived" || input.status === "cancelled") && job.status === "waiting_parts") {
    const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.repairPartRequests)
      .where(and(eq(s.repairPartRequests.businessId, bid), eq(s.repairPartRequests.jobId, job.id), inArray(s.repairPartRequests.status, ["requested", "ordered"])));
    if (!left?.n) status = (await changeStatus(tx, session, { jobId: job.id, to: "in_progress", note: "Parts arrived" })).status;
  }
  return { status };
}

export async function jobPartRequests(tx: Tx, session: Session, jobIdIn: number) {
  return tx.select({ id: s.repairPartRequests.id, name: s.repairPartRequests.name, quantity: s.repairPartRequests.quantity, supplier: s.repairPartRequests.supplier, note: s.repairPartRequests.note, status: s.repairPartRequests.status, createdAt: s.repairPartRequests.createdAt, arrivedAt: s.repairPartRequests.arrivedAt, by: s.users.firstName })
    .from(s.repairPartRequests).leftJoin(s.users, eq(s.users.id, s.repairPartRequests.requestedBy))
    .where(and(eq(s.repairPartRequests.businessId, session.business!.id), eq(s.repairPartRequests.jobId, jobIdIn))).orderBy(asc(s.repairPartRequests.id));
}

/** Parts to order the list shows at once (oldest first); the count and the shopping list cover every one. */
const OPEN_PARTS_MAX = 500;

/** Every part still to come, across the shop's open jobs this user may see (the Parts to order list), oldest first.
 *  The rows stop at `max`; `total` and `shopping` (quantity still to order per part name) cover all of them. */
export async function openPartRequests(tx: Tx, session: Session, max = OPEN_PARTS_MAX) {
  const bid = session.business!.id;
  const where = and(eq(s.repairPartRequests.businessId, bid), inArray(s.repairPartRequests.status, ["requested", "ordered"]), isNull(s.repairJobs.deletedAt), ne(s.repairJobs.status, "cancelled"),
    // the same jobs the repair list shows this user (location, technician scope), before the limit
    sql`exists (select 1 from repair_jobs j where j.id = ${s.repairJobs.id} and ${repairScopeSql(session)})`);
  const [rows, shopping] = await Promise.all([
    tx.select({ id: s.repairPartRequests.id, jobId: s.repairJobs.id, jobNo: s.repairJobs.jobNo, brand: s.repairJobs.brand, model: s.repairJobs.model,
      name: s.repairPartRequests.name, quantity: s.repairPartRequests.quantity, supplier: s.repairPartRequests.supplier, note: s.repairPartRequests.note, status: s.repairPartRequests.status, createdAt: s.repairPartRequests.createdAt, by: s.users.firstName,
      total: sql<number>`(count(*) over ())::int` })
      .from(s.repairPartRequests).innerJoin(s.repairJobs, eq(s.repairJobs.id, s.repairPartRequests.jobId)).leftJoin(s.users, eq(s.users.id, s.repairPartRequests.requestedBy))
      .where(where).orderBy(asc(s.repairPartRequests.createdAt), asc(s.repairPartRequests.id)).limit(max),
    tx.select({ name: s.repairPartRequests.name, qty: sql<number>`sum(${s.repairPartRequests.quantity})::int` })
      .from(s.repairPartRequests).innerJoin(s.repairJobs, eq(s.repairJobs.id, s.repairPartRequests.jobId))
      .where(and(where, eq(s.repairPartRequests.status, "requested"))).groupBy(s.repairPartRequests.name).orderBy(asc(s.repairPartRequests.name)),
  ]);
  return { rows, total: rows[0]?.total ?? 0, shopping };
}

// ───────────────────────────── pickup & drop ─────────────────────────────
const leg = z.object({ address: optText(300), at: optText(40), done: z.boolean().default(false) }).nullable().default(null);
export const pickupSchema = z.object({
  jobId, pickup: leg, drop: leg,
  riderId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  charge: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).max(1e7).nullable()).default(null),
  note: optText(300),
});

const isoOrNull = (v: string | null | undefined, field: string) => {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new AppError("Pick a valid date and time", field);
  return d.toISOString();
};

/** Save pickup & drop. A leg ticked "done" keeps the first time it was ticked; the rider must be a user of this shop. */
export async function savePickup(tx: Tx, session: Session, input: z.infer<typeof pickupSchema>) {
  const bid = session.business!.id;
  const job = await lockJob(tx, session, input.jobId);
  if (!can(session, "repair.pickup_drop") && !can(session, "repair.update")) throw new AppError("You need permission: repair.pickup_drop");
  if (input.riderId) {
    const [u] = await tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.id, input.riderId), eq(s.users.businessId, bid), eq(s.users.isActive, true)));
    if (!u) throw new AppError("Pick a staff member of this shop", "riderId");
  }
  const old = job.pickup ?? {};
  const legOf = (k: "pickup" | "drop", v: z.infer<typeof leg>) => {
    if (!v || (!v.address && !v.at)) return null;
    return { address: v.address, at: isoOrNull(v.at, `${k}.at`), done: v.done ? old[k]?.done ?? new Date().toISOString() : null };
  };
  const next: RepairPickup = JSON.parse(JSON.stringify({ pickup: legOf("pickup", input.pickup), drop: legOf("drop", input.drop), riderId: input.riderId, charge: input.charge == null ? null : new Decimal(input.charge).toFixed(2), note: input.note }));
  await tx.update(s.repairJobs).set({ pickup: next, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  const bits = [next.pickup ? `pickup${next.pickup.done && !old.pickup?.done ? " done" : ""}` : null, next.drop ? `drop${next.drop.done && !old.drop?.done ? " done" : ""}` : null].filter(Boolean);
  await logJobEvent(tx, session, job, null, bits.length ? `Pickup & drop: ${bits.join(", ")}${next.charge ? ` · charge ${next.charge}` : ""}` : "Pickup & drop removed");
  return { ok: true };
}

/** Is there anything to show for pickup & drop? */
export const hasPickup = (p: RepairPickup | null | undefined) => !!(p && (p.pickup || p.drop));
