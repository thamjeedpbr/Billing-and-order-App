"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { REPAIR_STATUSES } from "@/lib/db/schema";
import { requirePermission, type Session } from "@/lib/auth/session";
import { pingRepairJobs } from "@/lib/services/repair-live";
import { repairSettings, REPAIR_MESSAGE_EVENTS, STICKER_SIZES } from "@/lib/services/repair-settings";
import * as R from "@/lib/services/repair";
import type { Tx } from "@/lib/services/stock";

/** Repair job actions (modules/repair.md): Zod → permission → one transaction in services/repair.ts. */
async function tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> { const db = await getDb(); return db.transaction((t) => fn(t)); }
/** Revalidate the list / job pages and ping the job's location so live boards and lists refetch (services/repair-live.ts). */
const touched = async (session: Session, ...ids: Array<number | undefined>) => { revalidatePath("/repairs"); for (const id of ids) if (id) revalidatePath(`/repairs/${id}`); await pingRepairJobs(session.business?.id, ids); };
const jobId = z.object({ jobId: z.coerce.number().int() });

export const createJobsAction = action({
  schema: R.createJobsSchema, permission: "repair.create",
  run: async (input, session) => { const r = await tx((t) => R.createJobs(t, session, input)); await touched(session, ...r.ids); return r; },
});
export const updateJobAction = action({
  schema: R.updateJobSchema, permission: "repair.update",
  run: async (input, session) => { const r = await tx((t) => R.updateJob(t, session, input)); await touched(session, input.jobId); return r; },
});
export const changeStatusAction = action({
  schema: jobId.extend({ to: z.enum(REPAIR_STATUSES), note: z.string().trim().max(500).nullable().default(null) }), permission: "repair.change_status",
  run: async (input, session) => { const r = await tx((t) => R.changeStatus(t, session, input)); await touched(session, input.jobId); return r; },
});
export const assignTechnicianAction = action({
  schema: jobId.extend({ technicianId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()) }), permission: "repair.assign_technician",
  run: async (input, session) => { const r = await tx((t) => R.assignTechnician(t, session, input)); await touched(session, input.jobId); return r; },
});
export const addLineAction = action({
  schema: R.lineInSchema, permission: "repair.add_parts",
  run: async (input, session) => { const r = await tx((t) => R.addLine(t, session, input)); await touched(session, input.jobId); return r; },
});
export const setLineAction = action({
  schema: R.setLineSchema, permission: "repair.add_parts",
  run: async (input, session) => { const r = await tx((t) => R.setLine(t, session, input)); await touched(session, input.jobId); return r; },
});
export const removeLineAction = action({
  schema: R.removeLineSchema, permission: "repair.remove_parts",
  run: async (input, session) => { const r = await tx((t) => R.removeLine(t, session, input)); await touched(session, input.jobId); return r; },
});
export const takeAdvanceAction = action({
  schema: jobId.extend({ payments: R.moneyLinesSchema }), permission: "repair.create",
  run: async (input, session) => { const r = await tx((t) => R.takeAdvance(t, session, input)); await touched(session, input.jobId); return r; },
});
export const approveEstimateAction = action({
  schema: jobId.extend({ note: z.string().trim().max(300).nullable().default(null) }), permission: "repair.approve_estimate",
  run: async (input, session) => { const r = await tx((t) => R.approveEstimate(t, session, input)); await touched(session, input.jobId); return r; },
});
export const deliverAction = action({
  schema: R.deliverSchema, permission: "repair.deliver",
  run: async (input, session) => { const r = await tx((t) => R.deliver(t, session, input)); await touched(session, input.jobId); revalidatePath("/sales"); return r; },
});
export const cancelJobAction = action({
  schema: R.cancelSchema, permission: "repair.cancel",
  run: async (input, session) => { const r = await tx((t) => R.cancelJob(t, session, input)); await touched(session, input.jobId); return r; },
});
export const reopenAction = action({
  schema: R.reopenSchema, permission: "repair.reopen",
  run: async (input, session) => { const r = await tx((t) => R.reopen(t, session, input)); await touched(session, input.jobId, r.id); return r; },
});
export const deleteJobAction = action({
  schema: jobId.extend({ reason: z.string().trim().min(2, "Say why").max(300) }), permission: "repair.delete",
  run: async (input, session) => { const r = await tx((t) => R.deleteJob(t, session, input)); await touched(session, input.jobId); return r; },
});
export const logMessageAction = action({
  schema: jobId.extend({ event: z.enum(REPAIR_MESSAGE_EVENTS) }), permission: "repair.share",
  run: async (input, session) => { const r = await tx((t) => R.logMessage(t, session, input)); await touched(session, input.jobId); return r; },
});
export const rotateTokenAction = action({
  schema: jobId, permission: "repair.share",
  run: async (input, session) => { const r = await tx((t) => R.rotateToken(t, session, input)); await touched(session, input.jobId); return r; },
});
export const revealLockAction = action({
  schema: jobId, permission: "repair.view_lock",
  run: async (input, session) => tx((t) => R.revealLock(t, session, input)),
});
export const startInternalJobAction = action({
  schema: R.internalJobSchema, permission: "repair.create",
  run: async (input, session) => { const r = await tx((t) => R.startInternalJob(t, session, input)); await touched(session, r.id); return r; },
});

export const saveRepairSettingsAction = action({
  schema: z.object({
    problems: z.array(z.string()).default([]), accessories: z.array(z.string()).default([]), risks: z.array(z.string()).default([]), conditions: z.array(z.string()).default([]),
    warrantyDays: z.coerce.number().int().min(0).max(3650), overrunPct: z.coerce.number().min(0).max(1000), inspectionCharge: z.coerce.number().min(0),
    cardTerms: z.string().max(2000).default(""), afterTerms: z.string().max(2000).default(""),
    statusLabels: z.record(z.string(), z.string().max(40)).default({}),
    warrantyLabour: z.enum(["free", "normal"]).default("free"), warrantyParts: z.enum(["cost", "free", "normal"]).default("cost"),
    messages: z.record(z.string(), z.string().max(1000)).default({}),
    stickerSize: z.enum(STICKER_SIZES).default("50x25"),
    signatureAtDelivery: z.boolean().default(false),
  }),
  permission: "repair.settings",
  run: async (input, session) => {
    const value = repairSettings({ repair: input });
    await tx((t) => R.saveRepairSettings(t, session, value));
    revalidatePath("/", "layout");
    return value;
  },
});

/** Product search for parts / labour lines (stock at the job's shop). */
export async function searchPartsAction(q: string, locationId: number) {
  const session = await requirePermission("repair.add_parts");
  return R.searchParts(session, String(q ?? ""), Number(locationId));
}

/** New job: is this IMEI one we sold (product + warranty), and has it been in before? */
export async function imeiInfoAction(imei: string) {
  const session = await requirePermission("repair.create");
  return R.imeiInfo(session, String(imei ?? ""));
}

/** Technician board: the open cards again, when a live ping says a job changed (or the safety poll fires). */
export const boardCardsAction = action({
  schema: z.object({ tech: z.string().max(20).default("") }), permission: "repair.board",
  run: async (input, session) => R.boardJobs(session, { tech: R.repairScope(session) === "assigned" ? "" : input.tech }),
});
