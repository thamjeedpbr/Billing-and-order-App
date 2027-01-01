"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, sessionAction } from "@/lib/actions";
import { REPAIR_STATUSES } from "@/lib/db/schema";
import { can, ForbiddenError, requirePermission, requireSession, type Session } from "@/lib/auth/session";
import { pingRepairBranches, pingRepairJobs } from "@/lib/services/repair-live";
import { repairSettings, REPAIR_MESSAGE_EVENTS, REF_LABEL_MAX, STICKER_SIZES } from "@/lib/services/repair-settings";
import * as R from "@/lib/services/repair";
import * as X from "@/lib/services/repair-extras";
import { jobCharges, jobChargesSchema } from "@/lib/services/repair-prices";
import { transferJobs, transferSchema } from "@/lib/services/repair-transfer";
import * as I from "@/lib/services/repair-import";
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
/** Import from Excel: whose rows these are and which items are in the shop already; then the jobs, one customer per call. */
export const checkRepairImportAction = action({ schema: I.checkImportSchema, permission: "repair.create", run: (input, session) => I.checkRepairImport(session, input) });
export const importRepairsAction = action({
  schema: I.importJobsSchema, permission: "repair.create",
  run: async (input, session) => {
    const c = await I.importCustomer(session, input);
    const r = await tx((t) => I.importJobs(t, session, c.id, input)); await touched(session, ...r.ids);
    return { ...r, contactId: c.id, added: c.added };
  },
});
export const updateJobAction = action({
  schema: R.updateJobSchema, permission: "repair.update",
  run: async (input, session) => { const r = await tx((t) => R.updateJob(t, session, input)); await touched(session, input.jobId); return r; },
});
/** Send jobs to another branch (§Transfer): both branches' lists change. */
export const transferJobsAction = action({
  schema: transferSchema, permission: "repair.transfer",
  run: async (input, session) => { const { from, ...r } = await tx((t) => transferJobs(t, session, input)); await touched(session, ...r.moved.map((j) => j.id)); await pingRepairBranches(from); return r; },
});
export const changeStatusAction = action({
  // note · `at` = Ready earlier than now (repair.backdate) · `resolved` = was the fault fixed (at Ready)
  schema: jobId.extend({ to: z.enum(REPAIR_STATUSES), note: z.string().trim().max(500).nullable().default(null), at: z.string().trim().max(40).nullable().default(null), resolved: z.boolean().optional() }), permission: "repair.change_status",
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
/** The customer's points on what is still owed on a delivered job (the service also asks for sale.add_payment). */
export const payWithPointsAction = action({
  schema: R.payPointsSchema, permission: "loyalty.redeem",
  run: async (input, session) => { const r = await tx((t) => R.payWithPoints(t, session, input)); await touched(session, input.jobId); revalidatePath("/sales"); return r; },
});
/** Edit bill on a delivered job: what it would come to, then the change itself (the edit limits of any billed invoice). */
export const previewBillEditAction = action({ schema: R.editBillSchema, permission: "sale.update", run: (input, session) => tx((t) => R.previewBillEdit(t, session, input)) });
export const editBillAction = action({
  schema: R.editBillSchema, permission: "sale.update",
  run: async (input, session) => { const r = await tx((t) => R.editBill(t, session, input)); await touched(session, input.jobId); revalidatePath("/sales"); return r; },
});
/** Change the warranty of a delivered job (its last day, the note, each part's last day). */
export const editWarrantyAction = action({
  schema: R.editWarrantySchema, permission: "repair.edit_warranty",
  run: async (input, session) => { const r = await tx((t) => R.editWarranty(t, session, input)); await touched(session, input.jobId); return r; },
});
/** The customer claims the repair warranty: written down with its date; kept for repair = a new warranty job. */
export const claimWarrantyAction = action({
  schema: R.claimWarrantySchema, permission: "repair.reopen",
  run: async (input, session) => { const r = await tx((t) => R.claimWarranty(t, session, input)); await touched(session, input.jobId, r.newJob?.id); return r; },
});
/** An old part comes back from the customer: into stock, or written off as defective. */
export const takeBackPartAction = action({
  schema: R.takeBackSchema, permission: "repair.remove_parts",
  run: async (input, session) => { const r = await tx((t) => R.takeBackPart(t, session, input)); await touched(session, input.jobId); revalidatePath("/inventory/stock"); revalidatePath("/inventory/adjustments"); return r; },
});
export const removeClaimAction = action({
  schema: R.removeClaimSchema, permission: "repair.edit_warranty",
  run: async (input, session) => { const r = await tx((t) => R.removeClaim(t, session, input)); await touched(session, input.jobId); return r; },
});
/** Give money back from the job: the advance before delivery, a credit note on the bill after (never more than was paid). */
export const refundJobAction = action({
  schema: R.refundSchema, permission: "payment.refund",
  run: async (input, session) => { const r = await tx((t) => R.refundJob(t, session, input)); await touched(session, input.jobId); revalidatePath("/sales"); return r; },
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
export const setJobDiscountAction = action({
  schema: R.jobDiscountSchema, permission: "repair.discount",
  run: async (input, session) => { const r = await tx((t) => R.setJobDiscount(t, session, input)); await touched(session, input.jobId); return r; },
});
/** Batches: apply a status to all, add / link / remove a device, deliver every ready job with one payment. */
export const batchStatusAction = action({
  schema: R.batchStatusSchema, permission: "repair.change_status",
  run: async (input, session) => { const r = await tx((t) => R.batchChangeStatus(t, session, input)); await touched(session, input.jobId, ...r.moved.map((m) => m.id)); return r; },
});
export const addDeviceToBatchAction = action({
  schema: R.addToBatchSchema, permission: "repair.create",
  run: async (input, session) => { const r = await tx((t) => R.addDeviceToBatch(t, session, input)); await touched(session, input.jobId, r.id); return r; },
});
export const linkJobToBatchAction = action({
  schema: R.linkToBatchSchema, permission: "repair.update",
  run: async (input, session) => { const r = await tx((t) => R.linkJobToBatch(t, session, input)); await touched(session, input.jobId, input.otherJobId); return r; },
});
export const removeFromBatchAction = action({
  schema: R.removeFromBatchSchema, permission: "repair.update",
  run: async (input, session) => { const r = await tx((t) => R.removeFromBatch(t, session, input)); await touched(session, input.jobId); return r; },
});
export const deliverBatchAction = action({
  schema: R.deliverBatchSchema, permission: "repair.deliver",
  run: async (input, session) => { const r = await tx((t) => R.deliverBatch(t, session, input)); await touched(session, input.jobId, ...r.delivered.map((d) => d.id)); revalidatePath("/sales"); return r; },
});
/** Open jobs of the same customer that could join this job's batch. */
export const batchCandidatesAction = action({
  schema: jobId, permission: "repair.update",
  run: async (input, session) => R.batchCandidates(session, input.jobId),
});

/** QC ticks need repair.qc, a sign-off repair.qc_sign_off — checked in the service (sessionAction). */
export const saveQcAction = sessionAction({
  schema: R.qcSchema,
  run: async (input, session) => { const r = await tx((t) => R.saveQc(t, session, input)); await touched(session, input.jobId); return r; },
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
    productWarrantyLabour: z.enum(["free", "normal"]).default("free"), productWarrantyParts: z.enum(["cost", "free", "normal"]).default("cost"),
    warrantyTerms: z.array(z.string().max(300)).max(20).default([]), receiptShowParts: z.boolean().default(true), warrantyNudgeDays: z.coerce.number().int().min(1).max(90).default(7),
    stickerSize: z.enum(STICKER_SIZES).default("50x25"), cardFormat: z.enum(["a4", "compact", "a5", "80"]).default("a4"),
    signatureAtDelivery: z.boolean().default(false),
    brandModel: z.enum(["free", "list"]).default("free"),
    refLabel: z.string().trim().max(REF_LABEL_MAX, `${REF_LABEL_MAX} letters at most`).optional(),
    // docs/30 §2
    missingItems: z.array(z.string()).max(40).optional(),
    typeChips: z.record(z.string(), z.object({ problems: z.array(z.string()).max(40).optional(), accessories: z.array(z.string()).max(40).optional() })).optional(),
    itemTypes: z.array(z.object({
      key: z.string().max(40), label: z.string().trim().min(1, "Give each item type a name").max(40), icon: z.string().max(8), on: z.boolean(), idLabel: z.string().max(40), idHint: z.string().max(40), id2Label: z.string().max(40).nullable(),
      brandHint: z.string().max(40), modelHint: z.string().max(40), lock: z.boolean(),
      fields: z.array(z.object({ key: z.string().max(40), label: z.string().max(40), kind: z.enum(["text", "number", "pick"]), choices: z.array(z.string().max(80)).max(40).optional(), unit: z.string().max(12).optional() })).max(10),
      problems: z.array(z.string()).max(40).optional(), accessories: z.array(z.string()).max(40).optional(), missing: z.array(z.string()).max(40).optional(), conditions: z.array(z.string()).max(40).optional(), risks: z.array(z.string()).max(40).optional(), qc: z.array(z.string()).max(40).optional(),
    })).max(40).refine((t) => t.some((x) => x.on), { message: "Keep at least one item type on" }).optional(),
    priority: z.object({ normalHours: z.coerce.number().min(0).max(2400), urgentHours: z.coerce.number().min(0).max(2400), expressHours: z.coerce.number().min(0).max(2400), expressCharge: z.coerce.number().min(0) }).optional(),
    qc: z.object({ on: z.boolean(), required: z.boolean(), secondUser: z.boolean(), items: z.array(z.string().max(80)).max(40) }).optional(),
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
export async function searchPartsAction(q: string, locationId: number, contactId: number | null = null) {
  const session = await requirePermission("repair.add_parts");
  return R.searchParts(session, String(q ?? ""), Number(locationId), Number(contactId) || null);
}

/** What one customer pays for the charges of one model (New job, Add an item, + Labour): not the whole price list. */
export async function jobChargesAction(raw: unknown) {
  const session = await requireSession();
  if (!["repair.create", "repair.add_parts"].some((k) => can(session, k))) throw new ForbiddenError("repair.create");
  return jobCharges((await getDb()) as never, session.business!.id, jobChargesSchema.parse(raw));
}

/** New job: is this IMEI one we sold (product + warranty), and has it been in before? */
/** What the picked customer brought in before (New job). */
export async function customerItemsAction(contactId: number) {
  const session = await requirePermission("repair.create");
  return Number.isInteger(contactId) && contactId > 0 ? R.customerItems(session, contactId) : [];
}
export async function imeiInfoAction(imei: string) {
  const session = await requirePermission("repair.create");
  return R.imeiInfo(session, String(imei ?? ""));
}

/** Technician board: the open cards again, when a live ping says a job changed (or the safety poll fires). */
export const boardCardsAction = action({
  schema: z.object({ tech: z.string().max(20).default("") }), permission: "repair.board",
  run: async (input, session) => R.boardJobs(session, { tech: R.repairScope(session) === "assigned" ? "" : input.tech }),
});

/** The repairs list row menu: what "Change status" may move this job to (same map as the job page). */
export const jobMovesAction = action({
  schema: jobId, permission: "repair.change_status",
  run: async (input, session) => { const v = await R.getJob(session, input.jobId); return v ? { status: v.job.status, next: v.next } : { status: null, next: [] }; },
});

// ── docs/30 §2 slice E: time log, parts to order, pickup & drop (services/repair-extras.ts) ──
export const startTimerAction = action({
  schema: X.timerSchema, permission: "repair.time_log",
  run: async (input, session) => { const r = await tx((t) => X.startTimer(t, session, input)); await touched(session, input.jobId, r.stoppedJobId ?? undefined); return r; },
});
export const stopTimerAction = action({
  schema: X.timerSchema, permission: "repair.time_log",
  run: async (input, session) => { const r = await tx((t) => X.stopTimer(t, session, input)); await touched(session, input.jobId); return r; },
});
export const requestPartAction = action({
  schema: X.partRequestSchema, permission: "repair.add_parts",
  run: async (input, session) => { const r = await tx((t) => X.requestPart(t, session, input)); await touched(session, input.jobId); revalidatePath("/repairs/parts"); return r; },
});
export const setPartStatusAction = action({
  schema: X.partStatusSchema, permission: "repair.add_parts",
  run: async (input, session) => { const r = await tx((t) => X.setPartStatus(t, session, input)); await touched(session, input.jobId); revalidatePath("/repairs/parts"); return r; },
});
export const savePickupAction = sessionAction({
  schema: X.pickupSchema,
  run: async (input, session) => { const r = await tx((t) => X.savePickup(t, session, input)); await touched(session, input.jobId); return r; },
});
