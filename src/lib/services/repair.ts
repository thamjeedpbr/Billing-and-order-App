import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { RepairStatus } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { normaliseSerial } from "@/lib/serials";
import { BATCH_MAX } from "@/lib/repair-import-shape";
import { atLocalDate, localDay } from "@/lib/dates";
import { shopDayOf, shopDaysWhere } from "@/lib/shop-day";
import { claimCounts, claimRowsSql, jobClaims, oldParts } from "./repair-claims";
import { createAdjustmentTx } from "./inventory";
import { seal, open } from "@/lib/db/secret-box";
import { issueStock, addCostToLayer, stockTargetsFor, type Tx } from "./stock";
import { saveSaleTx, saleSchema, paymentSchema, cancelSaleTx, editFinalSaleTx, payBillPointsTx, saleTotalTx, type SaleInput, requireAccounts } from "./sale-post";
import { refreshPaid, storedPriceMode } from "./documents";
import { nextNumber } from "./numbering";
import { newPublicToken, serviceProduct, ownShopContact, takeMoney } from "./shop-common";
import { jobAdvance, JOB_REFUNDS_SQL } from "./repair-money";
import { refundContactTx, moneyReturnTx } from "./settle-post";
import { repairSettings, statusLabels, isOpenStatus, REPAIR_OPEN, LOCK_TYPES, warrantyDaysOf, PRIORITIES, promisedFor, qcDone, type RepairSettings } from "./repair-settings";
import { cleanDetails, itemTypeOf } from "./repair-items";
import { chargeTypesOf, customerPriceGroup, hasRepairModels, jobBrandModel, jobCharges, learnModels, repairBrandList, RP } from "./repair-prices";
import { finalBillEditState } from "./bill-edit-state";
import { waRepairStatus, waRepairEvent } from "./whatsapp";
import { syncDocumentCommissions } from "./commissions";
import { repairLoyalty } from "./loyalty";
import { pointsAllocated, pointsShareOf, returnPointsTx, splitPointsTx, type PointsTogether } from "./loyalty-pay";
import { duesAfterAdvance, fmtPts, pointsPart } from "@/lib/loyalty-config";
import { hasSignature } from "./attachments";
import { logEvent as auditLog } from "@/lib/db/log";
import { autoFeedbackTx } from "./feedback";
import { agentModeOf } from "@/lib/commission-rules";
import { moneyAmount } from "@/lib/money-input";
import { linkBusiness } from "@/lib/db/tenant";

/**
 * Repair jobs (modules/repair.md, docs/25 M1). Not a "use server" file: every write takes the caller's transaction and
 * the server-built session; `src/app/(app)/repairs/actions.ts` wraps them with `action()`.
 *
 * Money: the job bill is a draft `sale` (sub_type repair), made on the first part / labour line and re-saved through
 * the normal sale engine on every change. Stock moves only when the bill is finalised at Deliver (decided deviation
 * from the spec, which issued parts on add). Advances are wallet receipts (`ref_type = 'repair_job'`).
 */

// ───────────────────────────── statuses ─────────────────────────────
const OPEN = REPAIR_OPEN as readonly RepairStatus[];
/**
 * The one map of allowed moves. From an open status: any other open status (forward skips and back moves), or a close
 * (delivered / cancelled / returned unrepaired — each through its own function). A closed job never moves.
 */
export const REPAIR_TRANSITIONS: Record<RepairStatus, RepairStatus[]> = {
  received: [...OPEN.filter((x) => x !== "received"), "delivered", "cancelled", "returned_unrepaired"],
  diagnosing: [...OPEN.filter((x) => x !== "diagnosing"), "delivered", "cancelled", "returned_unrepaired"],
  waiting_approval: [...OPEN.filter((x) => x !== "waiting_approval"), "cancelled", "returned_unrepaired"],
  waiting_parts: [...OPEN.filter((x) => x !== "waiting_parts"), "delivered", "cancelled", "returned_unrepaired"],
  in_progress: [...OPEN.filter((x) => x !== "in_progress"), "delivered", "cancelled", "returned_unrepaired"],
  ready: [...OPEN.filter((x) => x !== "ready"), "delivered", "cancelled", "returned_unrepaired"],
  delivered: [],
  cancelled: [],
  returned_unrepaired: [],
};
export function canMove(from: RepairStatus, to: RepairStatus) { return REPAIR_TRANSITIONS[from]?.includes(to) ?? false; }
function assertMove(from: RepairStatus, to: RepairStatus) {
  if (!canMove(from, to)) throw new AppError(isOpenStatus(from) ? `A job can't go from ${from.replace(/_/g, " ")} to ${to.replace(/_/g, " ")}` : "This job is closed — it can't be changed", undefined, "CONFLICT");
}

// ───────────────────────────── input schemas ─────────────────────────────
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const optNum = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable());
const optText = (max = 500) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable()).default(null);
const chips = z.array(z.string().trim().min(1).max(80)).max(40).default([]);
const lockTypeSchema = z.enum(LOCK_TYPES).default("none");
const discType = z.preprocess((v) => (v === "" || v === "none" ? null : v), z.enum(["fixed", "percentage"]).nullable());
const discValue = z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0, "Discount can't be below 0"));
const optDate = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable()).default(null);

const detailsSchema = z.record(z.string().max(40), z.union([z.string().max(200), z.number()]).nullable());
export const deviceSchema = z.object({
  imei: optText(40), imei2: optText(40), brand: optText(80), model: optText(120), colour: optText(40),
  productId: optInt.default(null),
  problems: chips, description: optText(2000), accessoriesIn: chips, risks: chips,
  condition: z.record(z.string(), z.boolean().nullable()).default({}),
  lockType: lockTypeSchema, lockSecret: optText(200),
  estimate: optNum.default(null),
  notes: optText(2000),
  /** the other company's job number (Settings › Repair gives the box its name) */
  refNo: optText(60),
  /** the customer wants WhatsApp status updates for this job (auto-messages go only to these) */
  waUpdates: z.boolean().default(true),
  /** warranty the customer says the device is under (typed in by hand) */
  intakeWarranty: z.boolean().default(false), intakeWarrantyNote: optText(300), intakeWarrantyUntil: optDate,
  /** our own warranty (a phone we sold, or a repair of ours that still runs): make this a warranty job when one applies */
  warrantyClaim: z.boolean().default(true),
  /** the device came back from this earlier (closed) job; `keepLock` copies that job's lock when none is typed */
  cameBackFromJobId: optInt.default(null), keepLock: z.boolean().default(false),
  // docs/30 §2 (round 4)
  deviceType: z.string().regex(/^[a-z0-9_]{1,40}$/).default("phone"),
  /** the item type's extra fields (kilometres, fuel level…); only the type's own are kept */
  itemDetails: detailsSchema.default({}),
  missingItems: chips,
  priority: z.enum(PRIORITIES).default("normal"),
  /** several items handed in together: this one has its own promised time / technician (empty = the form's) */
  promisedAt: optText(40), technicianId: optInt.default(null),
  /** charges from Repairs › Repair prices put on the job's bill as labour lines; no amount = the list price */
  charges: z.array(z.object({ chargeTypeId: z.coerce.number().int(), amount: optNum.default(null) })).max(60).default([]),
});
export type DeviceInput = z.infer<typeof deviceSchema>;

export const moneyLinesSchema = z.array(paymentSchema).max(10).default([]);

export const createJobsSchema = z.object({
  contactId: z.coerce.number({ message: "Pick the customer" }).int(),
  locationId: optInt.default(null),
  technicianId: optInt.default(null),
  promisedAt: optText(40),
  devices: z.array(deviceSchema).min(1, "Add an item").max(BATCH_MAX, `${BATCH_MAX} items is the most for one batch`),
  advance: moneyLinesSchema,
  /** backdated intake (repair.backdate): when the device really came in */
  receivedAt: optText(40),
  /** the staff member who brought the job in (commission, docs/30 §2) */
  commissionAgentId: optInt.default(null),
});
export type CreateJobsInput = z.infer<typeof createJobsSchema>;

/** Edit an open job: only the fields sent change (no defaults here, so a partial update never blanks the rest). */
const maybeText = (max: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable()).optional();
const maybeChips = z.array(z.string().trim().min(1).max(80)).max(40).optional();
export const updateJobSchema = z.object({
  jobId: z.coerce.number().int(),
  imei: maybeText(40), imei2: maybeText(40), brand: maybeText(80), model: maybeText(120), colour: maybeText(40),
  productId: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().nullable()).optional(),
  problems: maybeChips, description: maybeText(2000), accessoriesIn: maybeChips, risks: maybeChips,
  condition: z.record(z.string(), z.boolean().nullable()).optional(),
  lockType: z.enum(LOCK_TYPES).optional(), lockSecret: maybeText(200),
  estimate: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().min(0).nullable()).optional(),
  notes: maybeText(2000), refNo: maybeText(60),
  promisedAt: maybeText(40),
  /** change the customer (only before any advance or final bill) */
  contactId: z.coerce.number().int().optional(),
  technicianId: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().nullable()).optional(),
  /** true = keep the saved lock secret when `lockSecret` is blank */
  keepLock: z.boolean().default(true),
  waUpdates: z.boolean().optional(),
  intakeWarranty: z.boolean().optional(), intakeWarrantyNote: maybeText(300),
  intakeWarrantyUntil: z.preprocess((v) => (v === "" ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()).optional(),
  deviceType: z.string().regex(/^[a-z0-9_]{1,40}$/).optional(), itemDetails: detailsSchema.optional(), missingItems: maybeChips, priority: z.enum(PRIORITIES).optional(),
  commissionAgentId: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().nullable()).optional(),
});

/** QC checklist before Ready (docs/30 §2): the technician's ticks, or a second user's sign-off. */
export const qcSchema = z.object({
  jobId: z.coerce.number().int(),
  checks: z.record(z.string().max(80), z.boolean()).default({}),
  note: optText(500),
  signOff: z.boolean().default(false),
});

export const lineInSchema = z.object({
  jobId: z.coerce.number().int(),
  /** outside = a part bought from another shop for this job: any name, price and purchase cost, no stock move */
  kind: z.enum(["part", "labour", "outside"]),
  variationId: optInt.default(null),
  /** labour: a charge of Repairs › Repair prices, at the price of this customer and model */
  chargeTypeId: optInt.default(null),
  description: optText(200),
  quantity: z.coerce.number().positive("Qty must be more than 0").default(1),
  unitPrice: optNum.default(null),
  serial: optText(60),
  /** warranty job: this part or work is not under the warranty, so it is charged at the normal price */
  notCovered: z.boolean().optional(),
  /** outside part: what the shop paid, per unit */
  cost: optNum.default(null),
  /** line discount (repair.discount): fixed = off each unit, percentage = off the price */
  discountType: discType.default(null), discountValue: discValue.default(0),
  /** part warranty in days: left out = the product's own warranty (if it has one), null / 0 = none */
  warrantyDays: optInt.optional(),
});
export const setLineSchema = z.object({
  jobId: z.coerce.number().int(), lineId: z.coerce.number().int(), quantity: z.coerce.number().positive("Qty must be more than 0"), unitPrice: optNum.default(null),
  discountType: discType.optional(), discountValue: discValue.optional(), cost: optNum.optional(),
  warrantyDays: optInt.optional(),
});
export const jobDiscountSchema = z.object({ jobId: z.coerce.number().int(), discountType: discType.default(null), discountValue: discValue.default(0) });
export const removeLineSchema = z.object({ jobId: z.coerce.number().int(), lineId: z.coerce.number().int(), reason: optText(300), /** the part taken off is faulty: written off, not sold again */ defective: z.boolean().optional() });
export const takeBackSchema = z.object({
  jobId: z.coerce.number().int(), lineId: z.coerce.number().int(), quantity: z.coerce.number().positive("Enter the quantity").default(1), serial: optText(100),
  condition: z.enum(["good", "defective"]), note: optText(300),
});
/** The warranty step of Deliver: days from the delivery day, or an explicit last day; nothing sent = the Settings default. */
const warrantyIn = { warrantyDays: optInt.default(null), warrantyUntil: optDate, warrantyNote: optText(500) };
const pointsIn = z.coerce.number({ message: "Enter the points to use" }).min(0, "Can't be negative").max(1_000_000_000);
export const deliverSchema = z.object({
  jobId: z.coerce.number().int(), payments: moneyLinesSchema, ...warrantyIn,
  /** handed back earlier than now (repair.backdate) */
  deliveredAt: optText(40),
  /** was the fault fixed? left out = as marked at Ready, else yes */
  resolved: z.boolean().optional(),
  /** set the job discount at Deliver (repair.discount); left out = keep the job's discount */
  discountType: discType.optional(), discountValue: discValue.optional(),
  /** loyalty points the customer pays with (loyalty.redeem); `payments` covers the rest */
  points: pointsIn.default(0),
});
/** Pay part of what is still owed on a delivered job with points. */
export const payPointsSchema = z.object({ jobId: z.coerce.number().int(), points: pointsIn.refine((v) => v > 0, "Enter the points to use") });
/** Edit bill on a delivered job: every line the bill has now is either in `lines` or in `removed`, so a stale page can't drop one unseen. */
export const editBillSchema = z.object({
  jobId: z.coerce.number().int(),
  lines: z.array(setLineSchema.omit({ jobId: true })).max(200).default([]),
  removed: z.array(z.coerce.number().int()).max(200).default([]),
  add: z.array(lineInSchema.omit({ jobId: true })).max(60).default([]),
  discountType: discType.optional(), discountValue: discValue.optional(),
  /** the new total is higher: money taken now */
  payments: moneyLinesSchema,
  /** the new total is lower than what was paid: give the difference back now this way; left out = it stays as the customer's advance */
  giveBack: z.object({ paymentMethodId: z.coerce.number({ message: "Pick how the money is given back" }).int(), accountId: optInt.default(null) }).nullable().default(null),
  note: optText(300),
});
export const cancelSchema = z.object({
  jobId: z.coerce.number().int(),
  as: z.enum(["cancelled", "returned_unrepaired"]).default("cancelled"),
  reason: z.string().trim().min(2, "Say why").max(500),
  inspectionCharge: optNum.default(null),
  payments: moneyLinesSchema,
  /** false = not resolved, needs follow-up; null = not marked */
  resolved: z.boolean().nullable().default(null),
});
export const reopenSchema = z.object({
  jobId: z.coerce.number().int(),
  problems: maybeChips, description: maybeText(2000), promisedAt: maybeText(40),
  technicianId: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().nullable()).optional(),
});
export const statusSchema = z.object({
  jobId: z.coerce.number().int(), to: z.enum(REPAIR_OPEN), note: optText(500),
  /** Ready earlier than now (repair.backdate) */
  at: optText(40),
  /** at Ready: was the fault fixed? */
  resolved: z.boolean().optional(),
});
export const editWarrantySchema = z.object({
  jobId: z.coerce.number().int(), warrantyUntil: optDate, warrantyNote: optText(500),
  parts: z.array(z.object({ lineId: z.coerce.number().int(), warrantyUntil: optDate })).max(60).default([]),
});
/** The customer uses the repair warranty: fixed on the spot, or kept for repair (a warranty job is made). */
export const claimWarrantySchema = z.object({
  jobId: z.coerce.number().int(), claimedOn: optDate, problem: z.string().trim().min(2, "Write what the customer says").max(1000),
  workDone: optText(1000), newJob: z.boolean().default(false),
});
export const removeClaimSchema = z.object({ jobId: z.coerce.number().int(), claimId: z.coerce.number().int(), reason: z.string().trim().min(2, "Say why").max(300) });
export const refundSchema = z.object({
  jobId: z.coerce.number().int(), amount: moneyAmount("Enter the amount to give back"),
  paymentMethodId: z.coerce.number({ message: "Pick how the money is given back" }).int(), accountId: optInt.default(null), note: optText(200),
});
export const internalJobSchema = z.object({ serialId: z.coerce.number().int(), problems: chips, description: optText(2000) });

// ───────────────────────────── access ─────────────────────────────
type Job = typeof s.repairJobs.$inferSelect;
const inMyLocations = (session: Session, locationId: number) => can(session, "location.access_all") || session.locationIds.includes(locationId);

/** What jobs a user sees: `view_assigned_only` is a restriction (only their own technician jobs) and wins. */
export function repairScope(session: Session): "assigned" | "all" | "own" | "none" {
  // view_all wins: Admin holds every key, including the technician's narrowing one
  if (can(session, "repair.view_all")) return "all";
  if (can(session, "repair.view_assigned_only")) return "assigned";
  if (can(session, "repair.view_own")) return "own";
  return "none";
}
export function canSeeJob(session: Session, job: Pick<Job, "locationId" | "technicianId" | "createdBy">) {
  if (!inMyLocations(session, job.locationId)) return false;
  const sc = repairScope(session); const me = session.user.id;
  if (sc === "all") return true;
  if (sc === "assigned") return job.technicianId === me;
  if (sc === "own") return job.createdBy === me || job.technicianId === me;
  return false;
}

async function loadJob(tx: Tx, session: Session, jobId: number): Promise<Job> {
  const [job] = await tx.select().from(s.repairJobs)
    .where(and(eq(s.repairJobs.id, jobId), eq(s.repairJobs.businessId, session.business!.id), isNull(s.repairJobs.deletedAt))).for("update");
  if (!job || !canSeeJob(session, job)) throw new AppError("Job not found");
  return job;
}
function assertOpen(job: Job) {
  if (!isOpenStatus(job.status)) throw new AppError("This job is closed — it can't be changed. A delivered job's bill is changed with Edit bill.", undefined, "CONFLICT");
}

async function logEvent(tx: Tx, session: Session, job: Pick<Job, "id" | "status">, to: RepairStatus | null, note: string | null, at?: Date | null) {
  const [ev] = await tx.insert(s.repairStatusEvents).values({ businessId: session.business!.id, jobId: job.id, fromStatus: job.status, toStatus: to ?? job.status, note, userId: session.user.id, ...(at ? { at } : {}) }).returning({ id: s.repairStatusEvents.id });
  if (to && to !== job.status) await waRepairStatus(tx, session.business!, job.id, to, String(ev?.id ?? "")); // WhatsApp auto-message (off by default)
}

const today = (session: Session) => localDay(new Date(), session.business!.timeZone);
const addDays = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const money4 = (v: number | null | undefined) => (v == null ? null : new Decimal(v).toFixed(4));

async function sealLock(type: string, secret: string | null): Promise<string | null> {
  if (type === "none" || !secret) return null;
  try { return await seal(secret); } catch { throw new AppError("Locks can't be saved on this install (no encryption key) — leave the lock as None and note it on paper", "lockSecret"); }
}

// ───────────────────────────── the job bill (draft sale) ─────────────────────────────
type LineIn = SaleInput["lines"][number];
export type BillLine = { lineId: number; lineNo: number; variationId: number; productId: number; name: string; description: string | null; kind: "part" | "labour" | "outside"; quantity: string; unitPrice: string; lineTotal: string; serials: string[]; unitCost: string | null;
  /** price before the line discount (inc tax) and the discount as entered */
  priceBefore: string; discountType: "fixed" | "percentage" | null; discountValue: string;
  /** part warranty: days, and its last day once the job is delivered */
  warrantyDays: number | null; warrantyUntil: string | null;
  /** staff only: who a stocked part was bought from, once it has left the shelf */ supplier: string | null };
/** A bill line as sale input, plus the outside-part cost the bill itself can't hold (repair_line_costs). */
type JobLine = LineIn & { outsideCost?: number | null; warrantyDays?: number | null; /** a delivered job's part keeps the last day it has */ warrantyUntil?: string | null };

async function billRows(tx: Tx, documentId: number) {
  return tx.select({ l: s.documentLines, productName: s.products.name, variationName: s.variations.name, manageStock: s.products.manageStock, stockFrom: s.products.stockFromVariationId, cost: s.variations.purchasePriceInc })
    .from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId))
    .where(eq(s.documentLines.documentId, documentId)).orderBy(asc(s.documentLines.lineNo));
}

/** The bill's lines as sale input again (inc-tax prices, as the repair screens always enter them). */
function asInput(r: Awaited<ReturnType<typeof billRows>>[number]): LineIn {
  const l = r.l;
  let unitPrice = Number(l.unitPriceBeforeDiscount), discountValue = Number(l.lineDiscountValue);
  if (storedPriceMode(l) === "exclusive" && Number(l.unitPriceExc) > 0) {
    const f = new Decimal(l.unitPriceInc).div(l.unitPriceExc);
    unitPrice = new Decimal(l.unitPriceBeforeDiscount).mul(f).toDecimalPlaces(4).toNumber();
    if (l.lineDiscountType === "fixed") discountValue = new Decimal(l.lineDiscountValue).mul(f).toDecimalPlaces(4).toNumber();
  }
  return {
    variationId: l.variationId, quantity: Number(l.quantity), unitPrice, priceMode: "inclusive", discountType: (l.lineDiscountType as "fixed" | "percentage" | null) ?? null, discountValue,
    taxCategoryId: l.taxCategoryId, layerId: null, serials: l.serialNumbers?.length ? l.serialNumbers : undefined, description: l.description, name: null, note: l.note, isKitchenItem: false, kitchenNote: null,
  };
}

/** Who the stock a part line drew from was bought from (the purchase behind its stock batches); known once the stock has left. */
async function partSuppliers(tx: Tx, businessId: number, documentId: number) {
  const rows = await tx.execute<{ line: number; names: string }>(sql`
    select a.document_line_id::int as line, string_agg(distinct c.display_name, ', ') as names
      from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id join stock_layers l on l.id = a.layer_id
      join documents pd on pd.id = l.source_document_id and pd.type = 'purchase' and pd.business_id = ${businessId} join contacts c on c.id = pd.contact_id
     where dl.document_id = ${documentId} group by 1`);
  return new Map(rows.map((r) => [Number(r.line), r.names]));
}

async function lineCosts(tx: Tx, documentId: number) {
  const rows = await tx.select({ lineId: s.repairLineCosts.documentLineId, cost: s.repairLineCosts.unitCost }).from(s.repairLineCosts)
    .innerJoin(s.documentLines, eq(s.documentLines.id, s.repairLineCosts.documentLineId)).where(eq(s.documentLines.documentId, documentId));
  return new Map(rows.map((r) => [r.lineId, r.cost]));
}

async function lineWarranties(tx: Tx, documentId: number) {
  const rows = await tx.select({ lineId: s.repairLineWarranties.documentLineId, days: s.repairLineWarranties.warrantyDays, until: s.repairLineWarranties.warrantyUntil }).from(s.repairLineWarranties)
    .innerJoin(s.documentLines, eq(s.documentLines.id, s.repairLineWarranties.documentLineId)).where(eq(s.documentLines.documentId, documentId));
  return new Map(rows.map((r) => [r.lineId, { days: r.days, until: r.until }]));
}

async function currentLines(tx: Tx, job: Job, status: "draft" | "final" = "draft") {
  if (!job.saleDocumentId) return [] as Array<{ lineId: number; input: JobLine; name: string; manageStock: boolean; lineTotal: string }>;
  const [doc] = await tx.select({ status: s.documents.status }).from(s.documents).where(and(eq(s.documents.id, job.saleDocumentId), eq(s.documents.businessId, job.businessId))).for("update");
  if (!doc || doc.status !== status) throw new AppError(status === "draft" ? "This job's bill is already final" : "This job's bill is not open for changes", undefined, "CONFLICT");
  const costs = await lineCosts(tx, job.saleDocumentId);
  const wars = await lineWarranties(tx, job.saleDocumentId);
  return (await billRows(tx, job.saleDocumentId)).map((r) => {
    const c = costs.get(r.l.id);
    return { lineId: r.l.id, input: { ...asInput(r), outsideCost: c != null ? Number(c) : null, warrantyDays: wars.get(r.l.id)?.days ?? null } as JobLine, name: r.l.description || r.productName, manageStock: r.manageStock || r.stockFrom != null, lineTotal: r.l.lineTotal };
  });
}

/** The job's own discount as the bill's header discount. */
const headerDiscount = (job: Pick<Job, "discountType" | "discountValue">) =>
  job.discountType === "fixed" || job.discountType === "percentage" ? { discountType: job.discountType, discountValue: Number(job.discountValue) } : { discountType: null, discountValue: 0 };

/**
 * Outside-part costs and part warranties ride on the bill lines by position: written again after every save (the lines
 * are rewritten). `fromDay` (the delivery day) turns each part's warranty days into its last day.
 */
async function stampCosts(tx: Tx, job: Pick<Job, "id" | "businessId">, documentId: number, lines: JobLine[], fromDay: string | null = null) {
  await tx.delete(s.repairLineCosts).where(and(eq(s.repairLineCosts.jobId, job.id), eq(s.repairLineCosts.businessId, job.businessId)));
  await tx.delete(s.repairLineWarranties).where(and(eq(s.repairLineWarranties.jobId, job.id), eq(s.repairLineWarranties.businessId, job.businessId)));
  if (!lines.some((l) => l.outsideCost != null || (l.warrantyDays ?? 0) > 0)) return;
  const ids = await tx.select({ id: s.documentLines.id }).from(s.documentLines).where(eq(s.documentLines.documentId, documentId)).orderBy(asc(s.documentLines.lineNo));
  const rows = lines.flatMap((l, i) => (l.outsideCost != null && ids[i] ? [{ documentLineId: ids[i]!.id, businessId: job.businessId, jobId: job.id, unitCost: new Decimal(l.outsideCost).toFixed(4) }] : []));
  if (rows.length) await tx.insert(s.repairLineCosts).values(rows);
  const wars = lines.flatMap((l, i) => ((l.warrantyDays ?? 0) > 0 && ids[i] ? [{ documentLineId: ids[i]!.id, businessId: job.businessId, jobId: job.id, warrantyDays: Math.round(l.warrantyDays!), warrantyUntil: l.warrantyUntil ?? (fromDay ? addDays(fromDay, Math.round(l.warrantyDays!)) : null) }] : []));
  if (wars.length) await tx.insert(s.repairLineWarranties).values(wars);
}

/** Re-save the draft with these lines (creates it on the first line, removes it when the last line goes). */
async function saveDraft(tx: Tx, session: Session, job: Job, lines: JobLine[]): Promise<{ id: number | null; total: string }> {
  if (!lines.length) {
    if (job.saleDocumentId) {
      await tx.delete(s.repairLineCosts).where(and(eq(s.repairLineCosts.jobId, job.id), eq(s.repairLineCosts.businessId, job.businessId)));
      await tx.delete(s.repairLineWarranties).where(and(eq(s.repairLineWarranties.jobId, job.id), eq(s.repairLineWarranties.businessId, job.businessId)));
      await tx.update(s.repairJobs).set({ saleDocumentId: null, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
      await tx.delete(s.documents).where(and(eq(s.documents.id, job.saleDocumentId), eq(s.documents.status, "draft"), eq(s.documents.businessId, job.businessId)));
      job.saleDocumentId = null;
    }
    return { id: null, total: "0" };
  }
  const input = saleSchema.parse({ id: job.saleDocumentId, status: "draft", subType: "repair", contactId: job.contactId, locationId: job.locationId, notes: `Repair job ${job.jobNo}`, lines, ...headerDiscount(job) });
  const r = await saveSaleTx(tx, session, input);
  await stampSerials(tx, r.id, lines);
  await stampCosts(tx, job, r.id, lines);
  if (job.saleDocumentId !== r.id) {
    await tx.update(s.repairJobs).set({ saleDocumentId: r.id, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
    job.saleDocumentId = r.id;
  }
  return { id: r.id, total: r.grandTotal };
}

/** A draft keeps the serial picked for a part on its line (the final save issues exactly that unit). */
async function stampSerials(tx: Tx, documentId: number, lines: LineIn[]) {
  if (!lines.some((l) => l.serials?.length)) return;
  const ids = await tx.select({ id: s.documentLines.id }).from(s.documentLines).where(eq(s.documentLines.documentId, documentId)).orderBy(asc(s.documentLines.lineNo));
  for (const [i, l] of lines.entries()) if (l.serials?.length && ids[i]) await tx.update(s.documentLines).set({ serialNumbers: l.serials.map(normaliseSerial) }).where(eq(s.documentLines.id, ids[i]!.id));
}

/** Bill above estimate × (1 + overrun %): the job waits for the customer's approval. */
async function checkEstimate(tx: Tx, session: Session, job: Job, total: string) {
  if (job.estimate == null || !(Number(job.estimate) > 0) || !isOpenStatus(job.status) || job.status === "waiting_approval") return false;
  const pct = repairSettings(session.business!.settings).overrunPct;
  const limit = new Decimal(job.estimate).mul(new Decimal(1).plus(new Decimal(pct).div(100)));
  if (new Decimal(total).lte(limit.plus(0.005))) return false;
  await logEvent(tx, session, job, "waiting_approval", `Bill ${new Decimal(total).toFixed(2)} is above the estimate ${new Decimal(job.estimate).toFixed(2)}`);
  await tx.update(s.repairJobs).set({ status: "waiting_approval", updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  job.status = "waiting_approval";
  return true;
}

/** Advance money still unapplied for this job and the other devices of its batch (all paid by the same customer). */
async function sameBatchIds(tx: Tx, job: Job) {
  return job.batchNo
    ? (await tx.select({ id: s.repairJobs.id }).from(s.repairJobs).where(and(eq(s.repairJobs.businessId, job.businessId), eq(s.repairJobs.batchNo, job.batchNo)))).map((r) => r.id)
    : [job.id];
}
async function batchAdvanceLeft(tx: Tx, job: Job) {
  const ids = await sameBatchIds(tx, job);
  let left = new Decimal(0);
  for (const id of ids) left = left.plus((await jobAdvance(tx, job.businessId, id)).left);
  return Decimal.max(left, 0);
}

/** A past time on the shop's clock for Ready / Delivered (repair.backdate); null = now. Never before the device came in. */
function backdated(session: Session, v: string | null | undefined, field: string, job: Pick<Job, "createdAt">): Date | null {
  if (!v) return null;
  const at = atLocalDate(v, session.business!.timeZone);
  if (Number.isNaN(at.getTime())) throw new AppError("Pick the date and time", field);
  if (Math.abs(at.getTime() - Date.now()) < 5 * 60_000) return null;
  if (!can(session, "repair.backdate")) throw new AppError("You need permission: repair.backdate", field);
  if (at.getTime() > Date.now()) throw new AppError("The time can't be in the future", field);
  if (job.createdAt && at.getTime() < new Date(job.createdAt).getTime()) throw new AppError("That is before the device came in", field);
  return at;
}

// ───────────────────────────── warranty ─────────────────────────────
export type WarrantyCase =
  | { kind: "repair"; jobId: number; jobNo: string; until: string; /** the job's own warranty still runs (else only a part's) */ jobCovered: boolean; parts: Array<{ name: string; until: string }> }
  | { kind: "product"; serialId: number; productId: number; productName: string; until: string };

/** Parts of a delivered job whose own warranty still runs on `day`. */
async function partsCovered(tx: Tx, businessId: number, jobId: number, day: string) {
  const rows = await tx.execute<{ name: string; until: string }>(sql`
    select coalesce(dl.description, p.name) as name, w.warranty_until::text as until
      from repair_line_warranties w join document_lines dl on dl.id = w.document_line_id join products p on p.id = dl.product_id
     where w.business_id = ${businessId} and w.job_id = ${jobId} and w.warranty_until >= ${day}::date order by w.warranty_until desc`);
  return [...rows];
}

/**
 * The one warranty check for a device coming in (New job, Came back, the IMEI lookup): (b) a repair of ours whose
 * warranty still runs — the job's own or one of its parts' — then (a) a phone we sold that is still under its product
 * warranty; null = neither. The repair comes first: it names the earlier job, so the new one is counted as its re-entry.
 */
export async function warrantyCase(tx: Tx, businessId: number, day: string, o: { imei?: string | null; fromJob?: Pick<Job, "id" | "jobNo" | "status" | "warrantyUntil" | "isInternal"> | null }): Promise<WarrantyCase | null> {
  const n = o.imei ? normaliseSerial(o.imei) : "";
  const jobs = o.fromJob ? [o.fromJob] : n.length >= 4 ? await tx.select({ id: s.repairJobs.id, jobNo: s.repairJobs.jobNo, status: s.repairJobs.status, warrantyUntil: s.repairJobs.warrantyUntil, isInternal: s.repairJobs.isInternal }).from(s.repairJobs)
    .where(and(eq(s.repairJobs.businessId, businessId), isNull(s.repairJobs.deletedAt), eq(s.repairJobs.status, "delivered"), eq(s.repairJobs.isInternal, false), sql`(${s.repairJobs.imei} = ${n} or ${s.repairJobs.imei2} = ${n})`)).orderBy(desc(s.repairJobs.id)).limit(5) : [];
  for (const j of jobs) {
    if (j.status !== "delivered" || j.isInternal) continue;
    const jobCovered = j.warrantyUntil != null && j.warrantyUntil >= day;
    const parts = await partsCovered(tx, businessId, j.id, day);
    if (!jobCovered && !parts.length) continue;
    const until = [...(jobCovered ? [j.warrantyUntil!] : []), ...parts.map((p) => p.until)].sort().at(-1)!;
    return { kind: "repair", jobId: j.id, jobNo: j.jobNo, until, jobCovered, parts };
  }
  if (n.length < 4) return null;
  const [ser] = await tx.select({ id: s.productSerials.id, productId: s.productSerials.productId, status: s.productSerials.status, warrantyUntil: s.productSerials.warrantyUntil, productName: s.products.name })
    .from(s.productSerials).innerJoin(s.products, eq(s.products.id, s.productSerials.productId))
    .where(and(eq(s.productSerials.businessId, businessId), sql`(${s.productSerials.serialNumber} = ${n} or ${s.productSerials.serial2} = ${n})`)).limit(1);
  if (ser && ser.status === "sold" && ser.warrantyUntil && ser.warrantyUntil >= day) return { kind: "product", serialId: ser.id, productId: ser.productId, productName: ser.productName, until: ser.warrantyUntil };
  return null;
}
/** One plain line for the screens: which warranty applies. */
export function warrantyCaseText(c: WarrantyCase | null): string {
  if (!c) return "No warranty of ours on this item — the job is billed normally.";
  if (c.kind === "product") return `We sold this item (${c.productName}) — under product warranty till ${c.until}.`;
  return c.jobCovered ? `We repaired it on job ${c.jobNo} — repair warranty runs till ${c.until}.`
    : `We repaired it on job ${c.jobNo} — part warranty still runs: ${c.parts.map((p) => `${p.name} till ${p.until}`).join(", ")}.`;
}

/** The earlier job a device came back from (picked at intake): closed, not a refurbish job, one this user may see. */
async function earlierJob(tx: Tx, session: Session, jobId: number) {
  const [j] = await tx.select().from(s.repairJobs).where(and(eq(s.repairJobs.id, jobId), eq(s.repairJobs.businessId, session.business!.id), isNull(s.repairJobs.deletedAt)));
  if (!j || !canSeeJob(session, j)) throw new AppError("The earlier job was not found", "cameBackFromJobId");
  if (isOpenStatus(j.status)) throw new AppError(`${j.jobNo} is still open — open that job instead`, "cameBackFromJobId", "CONFLICT");
  if (j.isInternal) throw new AppError("A refurbish job can't come back — start a new job", "cameBackFromJobId", "CONFLICT");
  return j;
}

// ───────────────────────────── create ─────────────────────────────
async function resolveLocation(tx: Tx, session: Session, locationId: number | null) {
  const bid = session.business!.id;
  const loc = locationId ?? session.user.defaultLocationId ?? session.locationIds[0] ?? null;
  if (loc == null) throw new AppError("Pick a location", "locationId");
  if (!inMyLocations(session, loc)) throw new AppError("No access to this location", "locationId");
  const [r] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, loc), eq(s.locations.businessId, bid), isNull(s.locations.deletedAt)));
  if (!r) throw new AppError("Unknown location", "locationId");
  return loc;
}
async function assertTechnician(tx: Tx, session: Session, technicianId: number | null) {
  if (technicianId == null) return;
  const [u] = await tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.id, technicianId), eq(s.users.businessId, session.business!.id), eq(s.users.isActive, true)));
  if (!u) throw new AppError("Unknown technician", "technicianId");
}
/** The staff member picked as the job's commission agent: an active user of this business (commissions module on). */
async function repairAgentFor(tx: Tx, session: Session, id: number | null | undefined) {
  if (!id || !session.business!.enabledModules?.commissions) return null;
  const mode = agentModeOf(session.business!.settings);
  if (mode === "logged_in_user") return null; // the one who bills earns
  const [u] = await tx.select({ id: s.users.id, agent: s.users.isCommissionAgent }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, session.business!.id), isNull(s.users.deletedAt), eq(s.users.isActive, true)));
  if (!u || (mode === "dedicated_agents" && !u.agent)) throw new AppError("Pick a sales agent from the list", "commissionAgentId");
  return u.id;
}
async function assertCustomer(tx: Tx, session: Session, contactId: number) {
  const [c] = await tx.select({ id: s.contacts.id, kind: s.contacts.kind, isDefault: s.contacts.isDefault }).from(s.contacts)
    .where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id), isNull(s.contacts.deletedAt)));
  if (!c || c.kind === "supplier") throw new AppError("Pick the customer", "contactId");
  if (c.isDefault) throw new AppError("A repair job needs the customer's name and mobile — pick or add the customer", "contactId");
}
async function assertProduct(tx: Tx, session: Session, productId: number | null | undefined) {
  if (productId == null) return;
  const [p] = await tx.select({ id: s.products.id }).from(s.products).where(and(eq(s.products.id, productId), eq(s.products.businessId, session.business!.id)));
  if (!p) throw new AppError("Unknown product", "productId");
}

type NewJob = Omit<typeof s.repairJobs.$inferInsert, "businessId" | "jobNo" | "publicToken" | "createdBy">;
async function insertJob(tx: Tx, session: Session, v: NewJob, jobNo?: string) {
  const bid = session.business!.id;
  const no = jobNo ?? await nextNumber(tx as never, { businessId: bid, locationId: v.locationId, docType: "repair", fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [job] = await tx.insert(s.repairJobs).values({ ...v, businessId: bid, jobNo: no, publicToken: `${await linkBusiness(tx, bid)}-${newPublicToken()}`, createdBy: session.user.id }).returning();
  await tx.insert(s.repairStatusEvents).values({ businessId: bid, jobId: job!.id, fromStatus: null, toStatus: job!.status, note: null, userId: session.user.id, at: v.createdAt ?? new Date() });
  await waRepairStatus(tx, session.business!, job!.id, job!.status); // WhatsApp auto-message (off by default)
  if (job!.estimate != null && Number(job!.estimate) > 0) await waRepairEvent(tx, session.business!, job!.id, "repair_estimate");
  return job!;
}

/** Our own serial for this IMEI that we sold (fills the product and the warranty badge on the job). */
async function soldSerial(tx: Tx, businessId: number, imei: string | null) {
  if (!imei) return null;
  const n = normaliseSerial(imei);
  if (n.length < 4) return null;
  const [r] = await tx.select({ id: s.productSerials.id, productId: s.productSerials.productId, status: s.productSerials.status, warrantyUntil: s.productSerials.warrantyUntil })
    .from(s.productSerials).where(and(eq(s.productSerials.businessId, businessId), sql`(${s.productSerials.serialNumber} = ${n} or ${s.productSerials.serial2} = ${n})`)).limit(1);
  return r && r.status === "sold" ? r : null;
}

/** New job(s): one per device, sharing one batch number when more than one; the advance lands in the customer's wallet. */
export async function createJobs(tx: Tx, session: Session, input: CreateJobsInput) {
  const bid = session.business!.id;
  await assertCustomer(tx, session, input.contactId);
  const locationId = await resolveLocation(tx, session, input.locationId);
  // technician defaults to the user when they are a technician (they only see their own jobs)
  const technicianId = input.technicianId ?? (repairScope(session) === "assigned" ? session.user.id : null);
  if ([input.technicianId, ...input.devices.map((d) => d.technicianId)].some((t) => t != null && t !== session.user.id) && !can(session, "repair.assign_technician")) throw new AppError("You need permission: repair.assign_technician", "technicianId");
  for (const t of new Set([technicianId, ...input.devices.map((d) => d.technicianId)])) await assertTechnician(tx, session, t);
  const createdAt = receivedAt(session, input.receivedAt);
  const rs = repairSettings(session.business!.settings);
  // typed promised time wins; else the priority's (Settings › Repair › Priority) — the most urgent device of the batch
  const top = input.devices.some((d) => d.priority === "express") ? "express" : input.devices.some((d) => d.priority === "urgent") ? "urgent" : "normal";
  const promisedAt = input.promisedAt ? atLocalDate(input.promisedAt, session.business!.timeZone) : promisedFor(rs, top, createdAt ?? new Date());
  const commissionAgentId = await repairAgentFor(tx, session, input.commissionAgentId);
  const jobs: Job[] = [];
  let batchNo: string | null = null;
  for (const [i, d] of input.devices.entries()) {
    await assertProduct(tx, session, d.productId);
    const ours = await soldSerial(tx, bid, d.imei);
    // came back from an earlier job (picked at intake), and the one warranty check: our repair, else our sale
    const from = d.cameBackFromJobId ? await earlierJob(tx, session, d.cameBackFromJobId) : null;
    const wc = d.warrantyClaim ? await warrantyCase(tx, bid, today(session), { imei: d.imei ?? from?.imei, fromJob: from }) : null;
    const backFrom = from?.id ?? (wc?.kind === "repair" ? wc.jobId : null);
    const lock = from && d.keepLock && !d.lockSecret ? { lockType: from.lockType, lockSecret: from.lockSecret } : { lockType: d.lockSecret ? d.lockType : "none", lockSecret: await sealLock(d.lockType, d.lockSecret) };
    const named = await jobBrandModel(tx, session, { ...d, contactId: input.contactId }).catch((e) => { throw e instanceof AppError && input.devices.length > 1 ? new AppError(`Item ${i + 1}: ${e.message}`, `devices.${i}.${e.field ?? "brand"}`) : e; });
    const jobNo = await nextNumber(tx as never, { businessId: bid, locationId, docType: "repair", fyStartMonth: session.business!.fyStartMonth ?? 4 });
    if (i === 0 && input.devices.length > 1) batchNo = jobNo;
    const job = await insertJob(tx, session, {
      locationId, batchNo, contactId: input.contactId, isInternal: false,
      productId: d.productId ?? ours?.productId ?? null, serialId: ours?.id ?? null,
      imei: d.imei ? normaliseSerial(d.imei) : null, imei2: d.imei2 ? normaliseSerial(d.imei2) : null, brand: named.brand, model: named.model, colour: d.colour,
      problems: d.problems, description: d.description, accessoriesIn: d.accessoriesIn, risks: d.risks, condition: d.condition,
      ...lock,
      estimate: money4(d.estimate), promisedAt: d.promisedAt ? atLocalDate(d.promisedAt, session.business!.timeZone) : promisedAt, technicianId: d.technicianId ?? technicianId, notes: d.notes, refNo: d.refNo, status: "received",
      waUpdates: d.waUpdates, ...intakeWarranty(d),
      isWarranty: !!wc, warrantyKind: wc?.kind ?? null, reopenedFromJobId: backFrom,
      deviceType: d.deviceType, itemDetails: cleanDetails(itemTypeOf(rs.itemTypes, d.deviceType), d.itemDetails), missingItems: d.missingItems, priority: d.priority, commissionAgentId,
      ...(createdAt ? { createdAt, updatedAt: createdAt } : {}),
    }, jobNo);
    if (wc) await tx.insert(s.repairStatusEvents).values({ businessId: bid, jobId: job.id, fromStatus: "received", toStatus: "received", note: `Warranty job — ${warrantyCaseText(wc)}`, userId: session.user.id, at: createdAt ?? new Date() });
    await addCharges(tx, session, job, d);
    if (backFrom) await tx.insert(s.repairStatusEvents).values({ businessId: bid, jobId: backFrom, fromStatus: from?.status ?? "delivered", toStatus: from?.status ?? "delivered", note: `Came back as ${job.jobNo}${wc ? " (warranty)" : ""}`, userId: session.user.id });
    jobs.push(job);
  }
  await learnChips(tx, session, input.devices);
  await learnModels(tx, session, input.devices);
  // the advance belongs to the first job (the batch's); Deliver applies it to any job of the batch
  const lines = input.advance.filter((p) => p.amount > 0);
  for (const p of lines) await takeMoney(tx, session, { ...p, referenceNo: p.referenceNo, contactId: input.contactId, locationId, purpose: "payment", refType: "repair_job", refId: jobs[0]!.id, note: `Advance for ${jobs[0]!.jobNo}` });
  for (const j of jobs) await auditLog(tx, { businessId: bid, userId: session.user.id, entity: "repair_job", entityId: j.id, action: "created", changes: { jobNo: j.jobNo, batchNo } });
  return { ids: jobs.map((j) => j.id), jobNos: jobs.map((j) => j.jobNo), batchNo };
}

/**
 * What one charge costs on this job: the list price of the customer's price group (else Normal). An amount typed counts
 * with repair.edit_price, or, for someone who may add labour, where the list has no price. Warranty jobs keep their rule.
 */
async function chargePricer(tx: Tx, session: Session, job: Job) {
  const types = await chargeTypesOf(tx, job.businessId), rs = repairSettings(session.business!.settings);
  const list = await jobCharges(tx, job.businessId, { contactId: job.contactId, locationId: job.locationId, brand: job.brand ?? "", model: job.model ?? "", deviceType: job.deviceType });
  const edit = can(session, "repair.edit_price");
  return (chargeTypeId: number, typed: number | null) => {
    const type = types.find((t) => t.id === chargeTypeId);
    if (!type) throw new AppError("This charge was removed from Repair prices. Reload the page.", "charges");
    const listed = list.charges.find((c) => c.chargeTypeId === chargeTypeId)?.amount;
    if (typed != null && (edit || (listed == null && can(session, "repair.add_parts")))) return { name: type.name, price: typed };
    if (listed == null) throw new AppError(typed == null ? `Enter the ${type.name} charge` : "You need permission: repair.edit_price", "unitPrice");
    return { name: type.name, price: job.isWarranty ? warrantyPrice(rs, "labour", Number(listed), 0, job.warrantyKind as "repair" | "product" | null) : Number(listed) };
  };
}
/** The charges ticked at intake: labour lines on the job's bill, and the estimate when none was typed. */
async function addCharges(tx: Tx, session: Session, job: Job, d: Pick<DeviceInput, "charges" | "estimate">) {
  if (!d.charges.length) return;
  const priceOf = await chargePricer(tx, session, job), svc = await serviceProduct(tx, job.businessId, "repair_service");
  const picked = [...new Map(d.charges.map((c) => [c.chargeTypeId, c])).values()].map((c) => priceOf(c.chargeTypeId, c.amount));
  const saved = await saveDraft(tx, session, job, picked.map((c) => ({ ...blankLine(), variationId: svc.variationId, unitPrice: c.price, description: c.name })));
  await logEvent(tx, session, job, null, `Charges: ${picked.map((c) => `${c.name} ${new Decimal(c.price).toFixed(2)}`).join(", ")}`);
  if (d.estimate == null && Number(saved.total) > 0) {
    await tx.update(s.repairJobs).set({ estimate: money4(Number(saved.total)) }).where(eq(s.repairJobs.id, job.id));
    job.estimate = money4(Number(saved.total));
  }
}

/** Backdated intake (repair.backdate): a past date / time on the shop's clock; null = now. */
function receivedAt(session: Session, v: string | null | undefined): Date | null {
  if (!v) return null;
  const at = atLocalDate(v, session.business!.timeZone);
  if (Number.isNaN(at.getTime())) throw new AppError("Pick the date the item came in", "receivedAt");
  if (Math.abs(at.getTime() - Date.now()) < 5 * 60_000) return null; // "now" — nothing to backdate
  if (!can(session, "repair.backdate")) throw new AppError("You need permission: repair.backdate", "receivedAt");
  if (at.getTime() > Date.now()) throw new AppError("The intake date can't be in the future", "receivedAt");
  if (at.getTime() < Date.now() - 366 * 86_400_000) throw new AppError("The intake date is more than a year back", "receivedAt");
  return at;
}

/** Warranty the customer claims, typed in at intake: kept only when ticked. */
function intakeWarranty(d: { intakeWarranty?: boolean; intakeWarrantyNote?: string | null; intakeWarrantyUntil?: string | null }) {
  return d.intakeWarranty ? { intakeWarranty: true, intakeWarrantyNote: d.intakeWarrantyNote ?? null, intakeWarrantyUntil: d.intakeWarrantyUntil ?? null } : { intakeWarranty: false, intakeWarrantyNote: null, intakeWarrantyUntil: null };
}

/**
 * Chips typed at intake (problems, accessories, risks) that Settings › Repair doesn't list yet join the list, so they
 * are offered next time — only with repair.settings; otherwise they stay on the job alone.
 */
async function learnChips(tx: Tx, session: Session, devices: Array<Pick<DeviceInput, "deviceType" | "problems" | "accessoriesIn" | "risks">>) {
  if (!can(session, "repair.settings")) return [] as string[];
  const bid = session.business!.id;
  // an issue of Repair prices is offered from there: it is not a new word
  const issues = new Set((await chargeTypesOf(tx, bid)).map((t) => t.name.toLowerCase()));
  devices = devices.map((d) => ({ ...d, problems: d.problems.filter((p) => !issues.has(p.toLowerCase())) }));
  type Cur = ReturnType<typeof repairSettings>;
  /** the settings with the new words put where they belong: the type's own list when it has one, else the main list */
  const learn = (cur: Cur) => {
    const value: Cur = { ...cur, itemTypes: cur.itemTypes.map((t) => ({ ...t })) }; const added: string[] = [];
    const put = (key: "problems" | "accessories" | "risks", deviceType: string, typed: string[]) => {
      const t = value.itemTypes.find((x) => x.key === deviceType); const own = t?.[key];
      const at = own?.length || (own && key !== "problems") ? own : value[key];
      const fresh = typed.filter((x, i) => typed.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i && !at.some((y) => y.toLowerCase() === x.toLowerCase()));
      if (!fresh.length) return;
      const next = [...at, ...fresh].slice(0, 40);
      if (at === own) t![key] = next; else value[key] = next;
      added.push(...fresh);
    };
    for (const d of devices) { put("problems", d.deviceType, d.problems); put("accessories", d.deviceType, d.accessoriesIn); put("risks", d.deviceType, d.risks); }
    return { value, added };
  };
  // nothing new against the settings this request already has: no need to lock the business row
  if (!learn(repairSettings(session.business!.settings)).added.length) return [];
  const [b] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid)).for("update");
  const { value, added } = learn(repairSettings((b?.settings ?? null) as Record<string, unknown> | null));
  if (!added.length) return [];
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{repair}', ${JSON.stringify(value)}::jsonb), updated_at = now() where id = ${bid}`);
  await auditLog(tx, { businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "repair_settings", changes: { learnedChips: added } });
  return added;
}

/** A refurbish job for a used phone in stock (modules/used-devices.md): booked to "Own shop", the phone goes in repair. */
export async function startInternalJob(tx: Tx, session: Session, input: { serialId: number; problems?: string[]; description?: string | null }) {
  const bid = session.business!.id;
  const [ser] = await tx.select().from(s.productSerials).where(and(eq(s.productSerials.id, input.serialId), eq(s.productSerials.businessId, bid))).for("update");
  if (!ser) throw new AppError("Phone not found");
  if (ser.status !== "in_stock") throw new AppError(`This phone is ${ser.status.replace(/_/g, " ")} — only a phone in stock can go for refurbishing`, undefined, "CONFLICT");
  if (ser.locationId == null) throw new AppError("This phone is not at a shop");
  const locationId = await resolveLocation(tx, session, ser.locationId);
  const contactId = await ownShopContact(tx, bid);
  const [p] = await tx.select({ name: s.products.name }).from(s.products).where(eq(s.products.id, ser.productId));
  const job = await insertJob(tx, session, {
    locationId, contactId, isInternal: true, productId: ser.productId, serialId: ser.id, imei: ser.serialNumber, imei2: ser.serial2, model: p?.name ?? null,
    problems: input.problems ?? [], description: input.description ?? null, technicianId: repairScope(session) === "assigned" ? session.user.id : null, status: "received",
  });
  await setSerialStatus(tx, session, ser.id, "in_repair", `Refurbish job ${job.jobNo}`);
  return { id: job.id, jobNo: job.jobNo };
}

async function setSerialStatus(tx: Tx, session: Session, serialId: number, to: "in_repair" | "in_stock", note: string) {
  const [cur] = await tx.select({ status: s.productSerials.status, locationId: s.productSerials.locationId }).from(s.productSerials).where(and(eq(s.productSerials.id, serialId), eq(s.productSerials.businessId, session.business!.id))).for("update");
  if (!cur || cur.status === to) return;
  if (to === "in_stock" && cur.status !== "in_repair") return; // sold / moved meanwhile: leave it
  await tx.update(s.productSerials).set({ status: to, updatedAt: new Date() }).where(eq(s.productSerials.id, serialId));
  await tx.insert(s.productSerialEvents).values({ businessId: session.business!.id, serialId, event: "status_changed", fromStatus: cur.status, toStatus: to, locationId: cur.locationId, note, userId: session.user.id });
}

// ───────────────────────────── edit ─────────────────────────────
const FIELD_LABEL: Record<string, string> = {
  brand: "brand", model: "model", colour: "colour", productId: "product", problems: "problem", description: "description", accessoriesIn: "accessories", risks: "risks", condition: "condition",
  notes: "comment", refNo: "job card ref.", imei: "item number", imei2: "second number", estimate: "estimate", promisedAt: "promised date", lockType: "lock", contactId: "customer", technicianId: "technician",
  waUpdates: "WhatsApp updates", deviceType: "kind of item", itemDetails: "item details", missingItems: "not handed in", priority: "priority", commissionAgentId: "commission agent", intakeWarranty: "warranty", intakeWarrantyNote: "warranty note", intakeWarrantyUntil: "warranty expiry",
};
export async function updateJob(tx: Tx, session: Session, input: z.infer<typeof updateJobSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  await assertProduct(tx, session, input.productId);
  const set: Partial<typeof s.repairJobs.$inferInsert> = { updatedAt: new Date() };
  const keys = ["brand", "model", "colour", "productId", "problems", "description", "accessoriesIn", "risks", "condition", "notes", "refNo", "deviceType", "missingItems"] as const;
  for (const k of keys) if (input[k] !== undefined) (set as Record<string, unknown>)[k] = input[k];
  // a new brand or model follows the "pick from the list" rule; the names the job already has stay as they are
  const nb = input.brand !== undefined ? input.brand : job.brand, nm = input.model !== undefined ? input.model : job.model;
  if (nb !== job.brand || nm !== job.model) Object.assign(set, await jobBrandModel(tx, session, { brand: nb, model: nm, imei: job.imei, deviceType: input.deviceType ?? job.deviceType, contactId: job.contactId }));
  if (input.itemDetails !== undefined) set.itemDetails = cleanDetails(itemTypeOf(repairSettings(session.business!.settings).itemTypes, input.deviceType ?? job.deviceType), input.itemDetails);
  if (input.imei !== undefined) set.imei = input.imei ? normaliseSerial(input.imei) : null;
  if (input.imei2 !== undefined) set.imei2 = input.imei2 ? normaliseSerial(input.imei2) : null;
  if (input.estimate !== undefined) set.estimate = money4(input.estimate);
  if (input.promisedAt !== undefined) set.promisedAt = input.promisedAt ? atLocalDate(input.promisedAt, session.business!.timeZone) : null;
  if (input.waUpdates !== undefined) set.waUpdates = input.waUpdates;
  if (input.priority !== undefined && input.priority !== job.priority) {
    if (!can(session, "repair.set_priority") && !can(session, "repair.update")) throw new AppError("You need permission: repair.set_priority", "priority");
    set.priority = input.priority;
  }
  if (input.commissionAgentId !== undefined && input.commissionAgentId !== job.commissionAgentId) set.commissionAgentId = await repairAgentFor(tx, session, input.commissionAgentId);
  if (input.intakeWarranty !== undefined) Object.assign(set, intakeWarranty({ intakeWarranty: input.intakeWarranty, intakeWarrantyNote: input.intakeWarrantyNote !== undefined ? input.intakeWarrantyNote : job.intakeWarrantyNote, intakeWarrantyUntil: input.intakeWarrantyUntil !== undefined ? input.intakeWarrantyUntil : job.intakeWarrantyUntil }));
  let recustomer = false;
  if (input.contactId !== undefined && input.contactId !== job.contactId) {
    if (job.isInternal) throw new AppError("An internal job stays on the shop", "contactId");
    await assertCustomer(tx, session, input.contactId);
    const adv = await jobAdvance(tx, job.businessId, job.id);
    if (Number(adv.taken) > 0) throw new AppError("An advance was taken from this customer — the customer can't be changed. Cancel the job and start a new one.", "contactId");
    set.contactId = input.contactId; recustomer = true;
  }
  if (input.technicianId !== undefined && input.technicianId !== job.technicianId) {
    if (!can(session, "repair.assign_technician")) throw new AppError("You need permission: repair.assign_technician", "technicianId");
    await assertTechnician(tx, session, input.technicianId);
    set.technicianId = input.technicianId;
  }
  if (input.lockType !== undefined) {
    if (input.lockType === "none") { set.lockType = "none"; set.lockSecret = null; }
    else if (input.lockSecret) { set.lockType = input.lockType; set.lockSecret = await sealLock(input.lockType, input.lockSecret); }
    else if (!input.keepLock || !job.lockSecret) { set.lockType = "none"; set.lockSecret = null; }
    else set.lockType = input.lockType;
  }
  await tx.update(s.repairJobs).set(set).where(eq(s.repairJobs.id, job.id));
  if (set.brand !== undefined && (nb !== job.brand || nm !== job.model)) await learnModels(tx, session, [{ brand: nb, model: nm, deviceType: input.deviceType ?? job.deviceType }]);
  // only what really changed (the edit screen sends every field)
  const norm = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : JSON.stringify(v));
  const fields = Object.keys(set).filter((k) => k !== "updatedAt" && (k === "lockSecret" ? set.lockSecret !== job.lockSecret && !!set.lockSecret : norm((set as Record<string, unknown>)[k]) !== norm((job as Record<string, unknown>)[k])))
    .map((k) => (k === "lockSecret" ? "lockType" : k)).filter((k, i, a) => a.indexOf(k) === i);
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "updated", changes: { fields } });
  const said = fields.filter((f) => f !== "technicianId");
  if (said.length) await logEvent(tx, session, job, null, `Details edited: ${said.map((f) => FIELD_LABEL[f] ?? f).join(", ")}`);
  if (fields.includes("technicianId")) await logTechnician(tx, session, job, set.technicianId ?? null);
  // the draft bill follows the customer
  if (recustomer && job.saleDocumentId) {
    const lines = (await currentLines(tx, job)).map((l) => l.input);
    await saveDraft(tx, session, { ...job, contactId: input.contactId! }, lines);
  }
  // first estimate given: the "estimate" WhatsApp message (once per job)
  if (input.estimate !== undefined && set.estimate != null && Number(set.estimate) > 0 && !(Number(job.estimate ?? 0) > 0)) await waRepairEvent(tx, session.business!, job.id, "repair_estimate");
  if (input.estimate !== undefined && job.saleDocumentId) {
    const [d] = await tx.select({ total: s.documents.grandTotal }).from(s.documents).where(eq(s.documents.id, job.saleDocumentId));
    await checkEstimate(tx, session, { ...job, estimate: set.estimate ?? null }, d?.total ?? "0");
  }
  return { id: job.id };
}

/** Move between open statuses (Deliver / Cancel have their own functions). */
export async function changeStatus(tx: Tx, session: Session, input: { jobId: number; to: RepairStatus; note?: string | null; at?: string | null; resolved?: boolean }) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  if (!isOpenStatus(input.to)) throw new AppError(input.to === "delivered" ? "Use Deliver to hand the item over and bill it" : "Use Cancel / Return unrepaired to close the job", undefined, "CONFLICT");
  if (input.to === job.status) return { status: job.status };
  assertMove(job.status, input.to);
  // Ready: when it was really ready (repair.backdate) and whether the fault is fixed; moving back from Ready clears both
  if (input.to === "ready" && !job.isInternal) {
    const rs = repairSettings(session.business!.settings);
    if (rs.qc.on && rs.qc.required && !qcDone(rs, job.qc)) throw new AppError(rs.qc.secondUser && job.qc?.at ? "The QC check needs a sign-off by someone else before Ready" : "Do the QC check before marking it Ready", undefined, "CONFLICT");
  }
  const at = input.to === "ready" ? backdated(session, input.at, "at", job) : null;
  const resolved = input.to === "ready" ? input.resolved ?? true : null;
  await logEvent(tx, session, job, input.to, [input.note, resolved === false ? "Not resolved" : null].filter(Boolean).join(" · ") || null, at);
  await tx.update(s.repairJobs).set({ status: input.to, updatedAt: new Date(), ...(input.to === "ready" ? { readyAt: at ?? new Date(), isResolved: resolved } : job.status === "ready" ? { readyAt: null, isResolved: null } : {}) }).where(eq(s.repairJobs.id, job.id));
  return { status: input.to };
}

/**
 * QC checklist (docs/30 §2): the technician saves the ticks (repair.qc); with "second user" on, a different user with
 * repair.qc_sign_off signs it off. Every listed check must be ticked to save it as done.
 */
export async function saveQc(tx: Tx, session: Session, input: z.infer<typeof qcSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  const rs = repairSettings(session.business!.settings);
  if (!rs.qc.on) throw new AppError("The QC checklist is off (Settings › Repair)");
  const qc = { ...(job.qc ?? {}) };
  if (input.signOff) {
    if (!can(session, "repair.qc_sign_off")) throw new AppError("You need permission: repair.qc_sign_off");
    if (!qc.at) throw new AppError("The QC check isn't done yet");
    if (rs.qc.secondUser && qc.by === session.user.id) throw new AppError("Someone other than the one who did the check must sign it off", undefined, "CONFLICT");
    Object.assign(qc, { signedBy: session.user.id, signedAt: new Date().toISOString() });
    await logEvent(tx, session, job, null, "QC signed off");
  } else {
    if (!can(session, "repair.qc") && !can(session, "repair.change_status")) throw new AppError("You need permission: repair.qc");
    const missing = rs.qc.items.filter((i) => !input.checks[i]);
    const checks = Object.fromEntries(rs.qc.items.map((i) => [i, !!input.checks[i]]));
    Object.assign(qc, { checks, note: input.note, by: session.user.id, at: missing.length ? undefined : new Date().toISOString(), signedBy: undefined, signedAt: undefined });
    await logEvent(tx, session, job, null, missing.length ? `QC: ${missing.length} not passed — ${missing.join(", ")}${input.note ? ` · ${input.note}` : ""}` : `QC passed${input.note ? ` · ${input.note}` : ""}`);
  }
  const clean = JSON.parse(JSON.stringify(qc));
  await tx.update(s.repairJobs).set({ qc: clean, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  return { done: qcDone(rs, clean) };
}

/** The job's history says who has it now. The words start with "Technician: ": phone alerts look for that (services/push.ts tellRepairs). */
async function logTechnician(tx: Tx, session: Session, job: Job, technicianId: number | null) {
  const [u] = technicianId ? await tx.select({ n: s.users.firstName }).from(s.users).where(eq(s.users.id, technicianId)) : [];
  await logEvent(tx, session, job, null, technicianId ? `Technician: ${u?.n ?? technicianId}` : "Technician removed");
}
export async function assignTechnician(tx: Tx, session: Session, input: { jobId: number; technicianId: number | null }) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  await assertTechnician(tx, session, input.technicianId);
  if (job.technicianId === input.technicianId) return { technicianId: job.technicianId };
  await tx.update(s.repairJobs).set({ technicianId: input.technicianId, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await logTechnician(tx, session, job, input.technicianId);
  return { technicianId: input.technicianId };
}

// ───────────────────────────── parts & labour ─────────────────────────────
/** Add a part or a labour line to the job bill. Stock does not move yet; a part with no stock here only warns. */
export async function addLine(tx: Tx, session: Session, input: z.infer<typeof lineInSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  const lines = await currentLines(tx, job);
  const { line, name, warning } = await newLine(tx, session, job, input, lines.map((l) => l.input));
  const saved = await saveDraft(tx, session, job, [...lines.map((l) => l.input), line]);
  await logEvent(tx, session, job, null, `Added ${name} × ${input.quantity}${line.discountValue > 0 ? ` less ${discText(line.discountType, line.discountValue)}` : ""}`);
  const approval = await checkEstimate(tx, session, job, saved.total);
  return { documentId: saved.id, total: saved.total, warning, waitingApproval: approval };
}

/** A part, outside part or labour as a bill line: priced and checked, nothing saved. `have` = the lines already on the bill. */
async function newLine(tx: Tx, session: Session, job: Job, input: Omit<z.infer<typeof lineInSchema>, "jobId">, have: JobLine[]) {
  const bid = session.business!.id;
  let line: JobLine; let name: string; let warning: string | null = null;
  const editPrice = can(session, "repair.edit_price");
  const rs = repairSettings(session.business!.settings);
  if (input.kind === "outside") {
    if (!input.description) throw new AppError("Name the part", "description");
    if (input.unitPrice == null) throw new AppError("Enter the selling price", "unitPrice");
    if (input.cost == null) throw new AppError("Enter what the part cost", "cost");
    const svc = await serviceProduct(tx, bid, "repair_service");
    line = { ...blankLine(), variationId: svc.variationId, quantity: input.quantity, unitPrice: input.unitPrice, description: input.description, outsideCost: input.cost, warrantyDays: partDays(input.warrantyDays) };
    name = `${input.description} (outside part)`;
  } else if (input.kind === "labour" && input.chargeTypeId) {
    const c = (await chargePricer(tx, session, input.notCovered ? { ...job, isWarranty: false } : job))(input.chargeTypeId, input.unitPrice);
    const svc = await serviceProduct(tx, bid, "repair_service");
    line = { ...blankLine(), variationId: svc.variationId, quantity: input.quantity, unitPrice: c.price, description: input.description ?? c.name };
    name = input.description ?? c.name;
  } else if (input.kind === "labour" && !input.variationId) {
    if (!input.description) throw new AppError("Say what work was done", "description");
    if (input.unitPrice == null) throw new AppError("Enter the charge", "unitPrice");
    const svc = await serviceProduct(tx, bid, "repair_service");
    line = { ...blankLine(), variationId: svc.variationId, quantity: input.quantity, unitPrice: input.unitPrice, description: input.description };
    name = input.description;
  } else {
    if (!input.variationId) throw new AppError("Pick a product", "variationId");
    const [v] = await tx.select({ id: s.variations.id, price: s.variations.sellPriceInc, cost: s.variations.purchasePriceInc, name: s.products.name, variation: s.variations.name, serialised: s.products.enableSerialNumbers, taxCategoryId: s.products.taxCategoryId,
      warrantyDuration: s.warranties.duration, warrantyUnit: s.warranties.durationUnit })
      .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.warranties, and(eq(s.warranties.id, s.products.warrantyId), isNull(s.warranties.deletedAt)))
      .where(and(eq(s.variations.id, input.variationId), eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt)));
    if (!v) throw new AppError("Product not found", "variationId");
    name = v.variation && v.variation !== "DEFAULT" ? `${v.name} - ${v.variation}` : v.name;
    const group = job.isInternal ? null : await customerPriceGroup(tx, bid, job.contactId, job.locationId);
    const [own] = group ? await tx.select({ price: groupPriceSql(group.id) }).from(s.variations).where(eq(s.variations.id, v.id)) : [];
    const usual = Number(own?.price ?? v.price);
    const price = input.unitPrice != null && editPrice ? input.unitPrice : job.isWarranty && !input.notCovered ? warrantyPrice(rs, input.kind, usual, Number(v.cost), job.warrantyKind) : usual;
    let serials: string[] | undefined;
    if (v.serialised && input.kind === "part") {
      if (!input.serial) throw new AppError("Scan the IMEI / serial number of this part", "serial");
      if (input.quantity !== 1) throw new AppError("A part with a serial number is added one at a time", "quantity");
      serials = [await pickSerial(tx, session, job, v.id, input.serial)];
    }
    // a part carries its own warranty: what was typed, else the product's warranty (products.warranty_id), else none
    const warrantyDays = input.kind !== "part" ? null : input.warrantyDays !== undefined ? partDays(input.warrantyDays) : warrantyDaysOf(v.warrantyDuration, v.warrantyUnit);
    line = { ...blankLine(), variationId: v.id, quantity: input.quantity, unitPrice: price, taxCategoryId: v.taxCategoryId, description: input.description, serials, warrantyDays };
    if (input.kind === "part") warning = await stockWarning(tx, bid, job.locationId, v.id, input.quantity + have.filter((l) => l.variationId === v.id).reduce((a, l) => a + l.quantity, 0));
  }
  if (input.discountValue > 0 && input.discountType) {
    assertLineDiscount(session, input.discountType, input.discountValue, line.unitPrice);
    line = { ...line, discountType: input.discountType, discountValue: input.discountValue };
  }
  return { line, name, warning };
}

const discText = (t: string | null | undefined, v: number | string) => (t === "percentage" ? `${new Decimal(v).toDecimalPlaces(2).toString()}%` : new Decimal(v).toFixed(2));
function assertLineDiscount(session: Session, type: "fixed" | "percentage" | null, value: number, unitPrice: number) {
  if (!(value > 0) || !type) return;
  if (!can(session, "repair.discount")) throw new AppError("You need permission: repair.discount", "discountValue");
  if (type === "percentage" && value > 100) throw new AppError("A discount can't be more than 100%", "discountValue");
  if (type === "fixed" && value > unitPrice + 0.0001) throw new AppError("The discount is more than the price", "discountValue");
}

/**
 * Warranty job pricing (Settings › Repair): labour free, parts at cost / free / normal price. A product-warranty claim
 * (`claim = "product"`: a phone we sold) has its own rule; a repair that came back uses the repair-warranty rule.
 */
export function warrantyPrice(rs: Pick<RepairSettings, "warrantyLabour" | "warrantyParts"> & Partial<Pick<RepairSettings, "productWarrantyLabour" | "productWarrantyParts">>, kind: "part" | "labour", price: number, cost: number, claim: "repair" | "product" | null = "repair") {
  const labour = claim === "product" ? rs.productWarrantyLabour ?? rs.warrantyLabour : rs.warrantyLabour;
  const parts = claim === "product" ? rs.productWarrantyParts ?? rs.warrantyParts : rs.warrantyParts;
  if (kind === "labour") return labour === "free" ? 0 : price;
  return parts === "free" ? 0 : parts === "cost" ? (Number.isFinite(cost) ? cost : price) : price;
}
/** Part warranty days as typed: a whole number of days up to 10 years, else none. */
const partDays = (v: number | null | undefined) => (v != null && v > 0 ? Math.min(Math.round(v), 3650) : null);

const blankLine = (): LineIn => ({ variationId: 0, quantity: 1, unitPrice: 0, priceMode: "inclusive", discountType: null, discountValue: 0, taxCategoryId: null, layerId: null, serials: undefined, description: null, name: null, note: null, isKitchenItem: false, kitchenNote: null });

async function pickSerial(tx: Tx, session: Session, job: Job, variationId: number, raw: string) {
  const n = normaliseSerial(raw);
  const [r] = await tx.select({ n: s.productSerials.serialNumber, status: s.productSerials.status, locationId: s.productSerials.locationId, variationId: s.productSerials.variationId })
    .from(s.productSerials).where(and(eq(s.productSerials.businessId, session.business!.id), sql`(${s.productSerials.serialNumber} = ${n} or ${s.productSerials.serial2} = ${n})`)).limit(1);
  if (!r) throw new AppError(`${n} is not in stock`, "serial");
  if (r.variationId !== variationId) throw new AppError(`${n} belongs to another item`, "serial");
  if (r.status !== "in_stock") throw new AppError(`${n} is ${r.status.replace(/_/g, " ")}`, "serial");
  if (r.locationId !== job.locationId) throw new AppError(`${n} is not at this shop`, "serial");
  const [taken] = await tx.execute<{ job_no: string }>(sql`
    select j.job_no from document_lines dl join documents d on d.id = dl.document_id join repair_jobs j on j.sale_document_id = d.id
     where d.business_id = ${session.business!.id} and d.type = 'sale' and d.status = 'draft' and d.sub_type = 'repair' and ${r.n} = any(dl.serial_numbers) limit 1`);
  if (taken) throw new AppError(`${n} is already on job ${taken.job_no}`, "serial");
  return r.n;
}

async function stockWarning(tx: Tx, businessId: number, locationId: number, variationId: number, need: number) {
  const t = (await stockTargetsFor(tx, businessId, [variationId])).get(variationId);
  if (!t) return null;
  const [lv] = await tx.select({ q: s.stockLevels.qtyOnHand }).from(s.stockLevels).where(and(eq(s.stockLevels.variationId, t.variationId), eq(s.stockLevels.locationId, locationId)));
  const have = new Decimal(lv?.q ?? 0).div(t.factor);
  return have.lt(need) ? `Only ${have.toDecimalPlaces(3).toString()} in stock at this shop — order the part before delivery` : null;
}

export async function setLine(tx: Tx, session: Session, input: z.infer<typeof setLineSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  const lines = await currentLines(tx, job);
  const i = lines.findIndex((l) => l.lineId === input.lineId);
  if (i < 0) throw new AppError("That line is no longer on the bill — reload the job");
  const cur = lines[i]!;
  const { line, said } = await changedLine(tx, session, job, cur, input);
  const saved = await saveDraft(tx, session, job, lines.map((l, j) => (j === i ? line : l.input)));
  await logEvent(tx, session, job, null, `Changed ${cur.name}: ${said}`);
  const approval = await checkEstimate(tx, session, job, saved.total);
  return { total: saved.total, waitingApproval: approval };
}

/** A bill line with its new qty, price, discount, cost and warranty: checked against the user's rights, nothing saved. */
async function changedLine(tx: Tx, session: Session, job: Job, cur: Awaited<ReturnType<typeof currentLines>>[number], input: Omit<z.infer<typeof setLineSchema>, "jobId">) {
  const svc = await serviceProduct(tx, job.businessId, "repair_service");
  const freeText = cur.input.variationId === svc.variationId;
  if (cur.input.serials?.length && input.quantity !== 1) throw new AppError("A part with a serial number is one per line", "quantity");
  const priceChanged = input.unitPrice != null && Math.abs(input.unitPrice - cur.input.unitPrice) > 0.004;
  if (priceChanged && !freeText && !can(session, "repair.edit_price")) throw new AppError("You need permission: repair.edit_price", "unitPrice");
  const price = priceChanged ? input.unitPrice! : cur.input.unitPrice;
  // the discount: only sent fields change; a change needs repair.discount
  const dType = input.discountType !== undefined ? input.discountType : cur.input.discountType;
  const dValue = input.discountValue !== undefined ? input.discountValue : cur.input.discountValue;
  const discChanged = (dType ?? null) !== (cur.input.discountType ?? null) || Math.abs((dType ? dValue : 0) - (cur.input.discountType ? cur.input.discountValue : 0)) > 0.00005;
  if (discChanged && !can(session, "repair.discount")) throw new AppError("You need permission: repair.discount", "discountValue");
  if (dType && dValue > 0) assertLineDiscount(session, dType, dValue, price);
  // an outside part's cost changes only for someone who may see costs
  let outsideCost = cur.input.outsideCost ?? null;
  if (input.cost != null && outsideCost != null && Math.abs(input.cost - outsideCost) > 0.00005) {
    if (!can(session, "repair.view_part_cost")) throw new AppError("You need permission: repair.view_part_cost", "cost");
    outsideCost = input.cost;
  }
  // part warranty: only a part (stock or outside) carries one; left out = unchanged
  const isPart = cur.manageStock || outsideCost != null;
  const warrantyDays = input.warrantyDays !== undefined && isPart ? partDays(input.warrantyDays) : cur.input.warrantyDays ?? null;
  const line: JobLine = { ...cur.input, quantity: input.quantity, unitPrice: price, discountType: dType && dValue > 0 ? dType : null, discountValue: dType && dValue > 0 ? dValue : 0, outsideCost, warrantyDays };
  const said = `× ${input.quantity}${priceChanged ? ` at ${new Decimal(input.unitPrice!).toFixed(2)}` : ""}${discChanged ? (dType && dValue > 0 ? ` · discount ${discText(dType, dValue)}` : " · no discount") : ""}`;
  const changed = priceChanged || discChanged || Math.abs(input.quantity - cur.input.quantity) > 0.00005 || outsideCost !== (cur.input.outsideCost ?? null) || warrantyDays !== (cur.input.warrantyDays ?? null);
  return { line, said, changed };
}

export async function removeLine(tx: Tx, session: Session, input: z.infer<typeof removeLineSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  if (job.status === "ready" && !input.reason) throw new AppError("The job is ready — say why the line is removed", "reason");
  const lines = await currentLines(tx, job);
  const cur = lines.find((l) => l.lineId === input.lineId);
  if (!cur) throw new AppError("That line is no longer on the bill — reload the job");
  const saved = await saveDraft(tx, session, job, lines.filter((l) => l.lineId !== input.lineId).map((l) => l.input));
  // stock has not left yet (a draft bill), so a good part needs nothing; a faulty one is written off
  let writeOff: string | null = null;
  if (input.defective) {
    const target = (await stockTargetsFor(tx, job.businessId, [cur.input.variationId])).get(cur.input.variationId);
    if (!cur.manageStock || cur.input.outsideCost != null || !target) throw new AppError("Only a part from stock can be written off as defective", "defective");
    const note = `Defective part, job ${job.jobNo} · ${cur.name}${input.reason ? ` · ${input.reason}` : ""}`;
    writeOff = (await adjustPart(tx, session, job, { direction: "out", variationId: target.variationId, quantity: new Decimal(cur.input.quantity).mul(target.factor).toNumber(), serials: cur.input.serials, layerId: cur.input.layerId ?? null, unitCost: null, note, lineNote: "Defective — written off" })).docNo;
  }
  await logEvent(tx, session, job, null, `Removed ${cur.name}${input.defective ? ` — defective, written off (${writeOff})` : ""}${input.reason ? ` — ${input.reason}` : ""}`);
  return { total: saved.total, writeOff };
}

// ───────────────────────────── old parts taken back ─────────────────────────────
const PART_REASONS = {
  in: { code: "repair_part_back", name: "Old part taken back (repair)", direction: "in", category: "abnormal" },
  out: { code: "returned_not_resalable", name: "Returned – not resalable", direction: "out", category: "normal" },
} as const;

/** One stock adjustment for a repair part, with the reason made when the business does not have it. */
async function adjustPart(tx: Tx, session: Session, job: Pick<Job, "businessId" | "locationId">, o: { direction: "in" | "out"; variationId: number; quantity: number; serials?: string[]; layerId: number | null; unitCost: number | null; note: string; lineNote: string }) {
  const want = PART_REASONS[o.direction];
  const find = () => tx.select({ id: s.stockAdjustmentReasons.id }).from(s.stockAdjustmentReasons).where(and(eq(s.stockAdjustmentReasons.businessId, job.businessId), eq(s.stockAdjustmentReasons.code, want.code))).limit(1);
  let [reason] = await find();
  if (!reason) { await tx.insert(s.stockAdjustmentReasons).values({ businessId: job.businessId, ...want }).onConflictDoNothing(); [reason] = await find(); }
  return createAdjustmentTx(tx, session, { locationId: job.locationId, reasonId: reason!.id, docDate: today(session), referenceNo: null, notes: o.note, amountRecovered: 0,
    lines: [{ variationId: o.variationId, direction: o.direction, quantity: o.quantity, layerId: o.layerId, unitCost: o.unitCost, lotNumber: null, expiryDate: null, note: o.lineNote, serials: o.serials?.length ? o.serials : undefined }] }, { serverCost: true });
}

/**
 * Take a part fitted on an earlier (delivered) job of this item back from the customer: a warranty job, or a delivered
 * job whose warranty is claimed. It comes into this job's branch at the cost it left at; a defective one is written off
 * at once. The old bill and its money are not touched (Refund does that).
 */
export async function takeBackPart(tx: Tx, session: Session, input: z.infer<typeof takeBackSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  if (job.isInternal || (!job.isWarranty && job.status !== "delivered")) throw new AppError("Parts are taken back on a warranty job or a delivered job", undefined, "CONFLICT");
  // two jobs of the same item must not take the same unit twice
  await tx.execute(sql`select 1 from document_lines where id = ${input.lineId} for update`);
  const part = (await oldParts(tx, job.businessId, job.id)).find((p) => p.lineId === input.lineId);
  if (!part || part.left <= 0) throw new AppError("That part was already taken back — reload the job", undefined, "CONFLICT");
  const serial = part.serialised ? normaliseSerial(input.serial ?? (part.serials.length === 1 ? part.serials[0]! : "")) : "";
  if (part.serialised && !part.serials.includes(serial)) throw new AppError("Pick the serial number / IMEI that came back", "serial");
  const quantity = part.serialised ? 1 : input.quantity;
  if (quantity > part.left + 0.00005) throw new AppError(`Only ${part.left} can be taken back`, "quantity");
  const target = (await stockTargetsFor(tx, job.businessId, [part.variationId])).get(part.variationId);
  if (!target?.own) throw new AppError("This item keeps no stock of its own — adjust stock on the item it is cut from", undefined, "STOCK");
  const [cost] = await tx.execute<{ c: string }>(sql`select coalesce(
    (select unit_cost from product_serials where business_id = ${job.businessId} and serial_number = ${serial}),
    (select sum(quantity * unit_cost) / nullif(sum(quantity), 0) from stock_layer_allocations where document_line_id = ${part.lineId}),
    (select purchase_price_exc from variations where id = ${target.variationId}), 0)::text as c`);
  const defective = input.condition === "defective";
  const lineNote = defective ? "Defective — written off" : "Good — back to stock";
  const note = `Taken back from job ${part.jobNo} on job ${job.jobNo} · ${part.name}${input.note ? ` · ${input.note}` : ""}`;
  const base = { variationId: target.variationId, quantity: new Decimal(quantity).mul(target.factor).toNumber(), serials: serial ? [serial] : undefined, unitCost: Number(cost!.c), note, lineNote };
  const back = await adjustPart(tx, session, job, { ...base, direction: "in", layerId: null });
  await tx.update(s.documentLines).set({ sourceLineId: part.lineId }).where(eq(s.documentLines.documentId, back.id));
  let writeOff: string | null = null;
  if (defective) {
    const [layer] = await tx.execute<{ id: number }>(sql`select id::int as id from stock_layers where source_document_id = ${back.id} order by id limit 1`);
    writeOff = (await adjustPart(tx, session, job, { ...base, direction: "out", layerId: layer?.id ?? null })).docNo;
  }
  const said = `Took back ${part.name}${quantity !== 1 ? ` × ${quantity}` : ""}${serial ? ` (${serial})` : ""} — ${defective ? `defective, written off (${writeOff})` : `good, back to stock (${back.docNo})`}${input.note ? ` · ${input.note}` : ""}`;
  await logEvent(tx, session, job, null, `${said}${part.jobId !== job.id ? ` · fitted on ${part.jobNo}` : ""}`);
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "part_taken_back", changes: { part: part.name, quantity, serial: serial || null, condition: input.condition, fittedOn: part.jobNo, stockIn: back.docNo, writeOff, note: input.note } });
  return { stockIn: back.docNo, writeOff };
}

// ───────────────────────────── money ─────────────────────────────
export async function takeAdvance(tx: Tx, session: Session, input: { jobId: number; payments: z.infer<typeof moneyLinesSchema> }) {
  const job = await loadJob(tx, session, input.jobId);
  await requireAccounts(tx, session.business!.id, job.locationId, input.payments);
  assertOpen(job);
  if (job.isInternal) throw new AppError("An internal job takes no money", undefined, "CONFLICT");
  const lines = input.payments.filter((p) => p.amount > 0);
  if (!lines.length) throw new AppError("Enter the amount", "amount");
  let total = new Decimal(0);
  for (const p of lines) {
    await takeMoney(tx, session, { ...p, contactId: job.contactId, locationId: job.locationId, purpose: "payment", refType: "repair_job", refId: job.id, note: `Advance for ${job.jobNo}` });
    total = total.plus(p.amount);
  }
  await logEvent(tx, session, job, null, `Advance ${total.toFixed(2)} taken`);
  return { amount: total.toFixed(2) };
}

export async function approveEstimate(tx: Tx, session: Session, input: { jobId: number; note?: string | null }) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  const [d] = job.saleDocumentId ? await tx.select({ total: s.documents.grandTotal }).from(s.documents).where(eq(s.documents.id, job.saleDocumentId)) : [];
  const total = d?.total ?? job.estimate ?? "0";
  // back to where the job was before it stopped for approval
  let back: RepairStatus = "in_progress";
  if (job.status === "waiting_approval") {
    const [ev] = await tx.select({ from: s.repairStatusEvents.fromStatus }).from(s.repairStatusEvents)
      .where(and(eq(s.repairStatusEvents.jobId, job.id), eq(s.repairStatusEvents.toStatus, "waiting_approval"), sql`${s.repairStatusEvents.fromStatus} <> 'waiting_approval'`)).orderBy(desc(s.repairStatusEvents.id)).limit(1);
    if (ev?.from && isOpenStatus(ev.from) && ev.from !== "waiting_approval") back = ev.from as RepairStatus;
  }
  const to = job.status === "waiting_approval" ? back : job.status;
  // the approved amount becomes the new estimate, so a further rise asks again
  await tx.update(s.repairJobs).set({ approvedAt: new Date(), approvedBy: session.user.id, estimate: new Decimal(total).toFixed(4), status: to, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await logEvent(tx, session, job, to, `Customer approved ${new Decimal(total).toFixed(2)}${input.note ? ` — ${input.note}` : ""}`);
  return { status: to };
}

/** The job discount (repair.discount): stored on the job and carried onto the bill as its header discount. */
export async function setJobDiscount(tx: Tx, session: Session, input: z.infer<typeof jobDiscountSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  await applyJobDiscount(tx, session, job, input.discountType, input.discountValue);
  const [d] = job.saleDocumentId ? await tx.select({ total: s.documents.grandTotal }).from(s.documents).where(eq(s.documents.id, job.saleDocumentId)) : [];
  return { discountType: job.discountType, discountValue: job.discountValue, total: d?.total ?? "0" };
}

async function applyJobDiscount(tx: Tx, session: Session, job: Job, type: "fixed" | "percentage" | null, value: number) {
  const t = type && value > 0 ? type : null; const v = t ? value : 0;
  if ((job.discountType ?? null) === t && new Decimal(job.discountValue ?? 0).minus(v).abs().lt(0.00005)) return false;
  if (!can(session, "repair.discount")) throw new AppError("You need permission: repair.discount", "discountValue");
  if (t === "percentage" && v > 100) throw new AppError("A discount can't be more than 100%", "discountValue");
  if (job.isInternal && t) throw new AppError("An internal job bills nothing — no discount", "discountValue");
  job.discountType = t; job.discountValue = new Decimal(v).toFixed(4);
  await tx.update(s.repairJobs).set({ discountType: t, discountValue: job.discountValue, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  if (job.saleDocumentId) await saveDraft(tx, session, job, (await currentLines(tx, job)).map((l) => l.input));
  await logEvent(tx, session, job, null, t ? `Job discount ${discText(t, v)}` : "Job discount removed");
  return true;
}

/** Hand the device back: finalise the job bill (INV number, stock out, advance from the wallet, payments / credit). */
export async function deliver(tx: Tx, session: Session, input: z.infer<typeof deliverSchema>, /** one job of a batch whose points were split (deliverBatch) */ batch?: PointsTogether & { /** the most its bill takes from the shared advance */ wallet: Decimal }) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  assertMove(job.status, "delivered");
  if (job.isInternal) return deliverInternal(tx, session, job);
  if (repairSettings(session.business!.settings).signatureAtDelivery && !(await hasSignature(tx, job.businessId, "repair_job", job.id, "delivery")))
    throw new AppError("The customer must sign before the device is handed back", "signature");
  // the warranty step: an explicit last day, or days (the Settings default when nothing was sent) from the delivery day
  const at = backdated(session, input.deliveredAt, "deliveredAt", job);
  const fromDay = localDay(at ?? new Date(), session.business!.timeZone);
  if (input.warrantyUntil && input.warrantyUntil < fromDay) throw new AppError("The warranty can't end before the device is handed back", "warrantyUntil");
  const days = input.warrantyDays ?? repairSettings(session.business!.settings).warrantyDays;
  if (days > 3650) throw new AppError("A warranty can't run longer than 10 years", "warrantyDays");
  if (input.discountType !== undefined || input.discountValue !== undefined) await applyJobDiscount(tx, session, job, input.discountType !== undefined ? input.discountType : (job.discountType as "fixed" | "percentage" | null), input.discountValue ?? Number(job.discountValue));
  let bill: { id: number; docNo: string | null; due: string; wallet: string } | null = null;
  if (job.saleDocumentId) {
    const lines = (await currentLines(tx, job)).map((l) => l.input);
    const held = await batchAdvanceLeft(tx, job);
    const walletAmount = (batch ? Decimal.min(held, batch.wallet) : held).toNumber();
    const r = await saveSaleTx(tx, session, saleSchema.parse({ id: job.saleDocumentId, status: "final", subType: "repair", ...(job.commissionAgentId && agentModeOf(session.business!.settings) !== "logged_in_user" ? { commissionAgentId: job.commissionAgentId } : {}), contactId: job.contactId, locationId: job.locationId, notes: `Repair job ${job.jobNo}`, lines, ...headerDiscount(job), payments: input.payments, walletAmount, walletPrefer: { refType: "repair_job", refIds: await sameBatchIds(tx, job) } }), { points: input.points, together: batch });
    await stampCosts(tx, job, r.id, lines, fromDay); // part warranties start on the delivery day
    bill = { id: r.id, docNo: r.docNo, due: r.due, wallet: r.wallet };
  } else if (input.payments.length || input.points) throw new AppError("This job has no bill — nothing to collect", "payments");
  const warrantyUntil = input.warrantyUntil ?? (days > 0 ? addDays(fromDay, days) : null);
  const warrantyNote = input.warrantyNote ?? null;
  const resolved = input.resolved ?? job.isResolved ?? true;
  await tx.update(s.repairJobs).set({ status: "delivered", deliveredAt: at ?? new Date(), deliveredBy: session.user.id, warrantyUntil, warrantyNote, isResolved: resolved, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await logEvent(tx, session, job, "delivered", [bill ? `Billed ${bill.docNo}` : "Delivered — no charge", bill && input.points ? `${fmtPts(input.points)} points used` : null, warrantyUntil ? `warranty till ${warrantyUntil}` : "no warranty", resolved ? null : "not resolved"].filter(Boolean).join(" · "), at);
  if (bill) await syncDocumentCommissions(tx, session, bill.id); // the technician's commission (modules/commissions.md)
  await autoFeedbackTx(tx, session.business!, "repair", job.id, session.user.id); // docs/30 §3 (module and setting decide)
  return { status: "delivered" as const, bill, warrantyUntil, warrantyNote };
}

/** Use the customer's points on what is still owed on a delivered job's bill (sale.add_payment + loyalty.redeem). */
export async function payWithPoints(tx: Tx, session: Session, input: z.infer<typeof payPointsSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  if (!can(session, "sale.add_payment")) throw new AppError("You need permission: sale.add_payment");
  const [doc] = job.saleDocumentId ? await tx.select().from(s.documents).where(and(eq(s.documents.id, job.saleDocumentId), eq(s.documents.businessId, job.businessId), eq(s.documents.type, "sale"), eq(s.documents.status, "final"))).for("update") : [];
  if (!doc?.contactId) throw new AppError("This job has no bill to pay", undefined, "CONFLICT");
  const p = await payBillPointsTx(tx, session, doc.id, input.points, new Date());
  await logEvent(tx, session, job, null, `${fmtPts(p.points)} points used — ${p.value.toFixed(2)} paid on ${doc.docNo}`);
  return { points: p.points.toString(), value: p.value.toFixed(2), due: p.due.toFixed(2) };
}

/**
 * Change the warranty of a delivered job (repair.edit_warranty): the job's last day and note, and each part's last day.
 * The old and new values go to the audit log and onto the timeline.
 */
export async function editWarranty(tx: Tx, session: Session, input: z.infer<typeof editWarrantySchema>) {
  const job = await loadJob(tx, session, input.jobId);
  if (!can(session, "repair.edit_warranty")) throw new AppError("You need permission: repair.edit_warranty");
  if (job.status !== "delivered" || job.isInternal) throw new AppError("Only a delivered job has a warranty to change", undefined, "CONFLICT");
  const fromDay = localDay(job.deliveredAt ?? new Date(), session.business!.timeZone);
  const check = (until: string | null, field: string) => {
    if (until && until < fromDay) throw new AppError("The warranty can't end before the delivery date", field);
    if (until && until > addDays(fromDay, 3650)) throw new AppError("A warranty can't run longer than 10 years", field);
  };
  check(input.warrantyUntil, "warrantyUntil");
  const parts: Array<{ lineId: number; from: string | null; to: string | null }> = [];
  if (input.parts.length) {
    if (!job.saleDocumentId) throw new AppError("This job has no parts", "parts");
    const lines = new Set((await tx.select({ id: s.documentLines.id }).from(s.documentLines).where(eq(s.documentLines.documentId, job.saleDocumentId))).map((l) => l.id));
    const cur = await lineWarranties(tx, job.saleDocumentId);
    for (const p of input.parts) {
      if (!lines.has(p.lineId)) throw new AppError("That part is not on this job's bill", "parts");
      check(p.warrantyUntil, "parts");
      const was = cur.get(p.lineId)?.until ?? null;
      if (was === p.warrantyUntil) continue;
      await tx.delete(s.repairLineWarranties).where(and(eq(s.repairLineWarranties.documentLineId, p.lineId), eq(s.repairLineWarranties.businessId, job.businessId)));
      if (p.warrantyUntil) await tx.insert(s.repairLineWarranties).values({ documentLineId: p.lineId, businessId: job.businessId, jobId: job.id, warrantyUntil: p.warrantyUntil,
        warrantyDays: Math.max(1, Math.round((Date.parse(`${p.warrantyUntil}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86_400_000)) });
      parts.push({ lineId: p.lineId, from: was, to: p.warrantyUntil });
    }
  }
  const changed = (job.warrantyUntil ?? null) !== input.warrantyUntil || (job.warrantyNote ?? null) !== input.warrantyNote;
  if (!changed && !parts.length) return { warrantyUntil: job.warrantyUntil, warrantyNote: job.warrantyNote, changed: false };
  if (changed) await tx.update(s.repairJobs).set({ warrantyUntil: input.warrantyUntil, warrantyNote: input.warrantyNote, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "warranty_changed",
    changes: { from: { warrantyUntil: job.warrantyUntil, warrantyNote: job.warrantyNote }, to: { warrantyUntil: input.warrantyUntil, warrantyNote: input.warrantyNote }, parts } });
  const said = [
    (job.warrantyUntil ?? null) !== input.warrantyUntil ? `${input.warrantyUntil ? `till ${input.warrantyUntil}` : "no warranty"} (was ${job.warrantyUntil ? `till ${job.warrantyUntil}` : "no warranty"})` : null,
    (job.warrantyNote ?? null) !== input.warrantyNote ? "note changed" : null,
    parts.length ? `${parts.length} part warrant${parts.length > 1 ? "ies" : "y"} changed` : null,
  ].filter(Boolean).join(" · ");
  await logEvent(tx, session, job, null, `Warranty changed: ${said}`);
  return { warrantyUntil: input.warrantyUntil, warrantyNote: input.warrantyNote, changed: true };
}

/**
 * Give money back from the job (payment.refund), never more than was paid on it.
 * - Bill not final yet (open job, or closed without a bill): the job's own advance goes back through the normal
 *   refund of held money (settle-post refundContactTx) — the wallet drops by the same amount.
 * - Bill final (delivered, or an inspection bill): a money-only credit note against that bill, paid out at once
 *   (settle-post moneyReturnTx) — capped at what was received on the bill less what was already given back on it.
 * Either way the refund payment is tagged to the job, so the job shows what was refunded. On a bill partly paid with
 * points, the same share of the refund goes back as points (loyalty-pay.ts returnPointsTx); only the rest is money.
 */
export async function refundJob(tx: Tx, session: Session, input: z.infer<typeof refundSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  await requireAccounts(tx, session.business!.id, job.locationId, [input]);
  if (job.isInternal) throw new AppError("An internal job takes no money", undefined, "CONFLICT");
  const amount = new Decimal(input.amount).toDecimalPlaces(2);
  const [doc] = job.saleDocumentId ? await tx.select({ id: s.documents.id, status: s.documents.status, docNo: s.documents.docNo }).from(s.documents).where(and(eq(s.documents.id, job.saleDocumentId), eq(s.documents.businessId, job.businessId))).for("update") : [];
  const note = `Refund — repair job ${job.jobNo}${input.note ? ` · ${input.note}` : ""}`;
  const m = await refundable(tx, job, doc ?? null);
  if (amount.gt(m.refundable.plus(0.005))) throw new AppError(m.refundable.lte(0.005) ? "Nothing was paid on this job — there is nothing to give back" : `Only ${m.refundable.toFixed(2)} can be given back on this job`, "amount");
  // an advance still held goes back first (no credit note needed); the rest comes off the final bill
  const fromAdvance = Decimal.min(amount, m.advanceLeft), fromBill = amount.minus(fromAdvance);
  let creditNote: { id: number; docNo: string } | null = null;
  if (fromAdvance.gt(0.004)) {
    await refundContactTx(tx, session, { contactId: job.contactId, side: "customer", amount: fromAdvance.toNumber(), paymentMethodId: input.paymentMethodId, accountId: input.accountId, paidAt: new Date().toISOString(), referenceNo: null, note, documentId: null }, { locationId: job.locationId });
  }
  let asPoints = new Decimal(0);
  if (fromBill.gt(0.004) && doc) {
    const share = await pointsShareOf(tx, job.businessId, doc.id);
    const cash = fromBill.minus(pointsPart(fromBill, share.held, share.worth));
    const r = await moneyReturnTx(tx, session, { contactId: job.contactId, side: "customer", amount: fromBill.toNumber(), docDate: new Date().toISOString(), note,
      payNow: cash.gt(0.004) ? [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: cash.toNumber(), referenceNo: null }] : null }, { locationId: job.locationId });
    // the note belongs to the job bill: later returns on the bill count it, and the commission follows (commissions.ts)
    await tx.update(s.documents).set({ parentId: doc.id, locationId: job.locationId }).where(and(eq(s.documents.id, r.id), eq(s.documents.businessId, job.businessId)));
    asPoints = await returnPointsTx(tx, session, { sale: { id: doc.id, contactId: job.contactId, locationId: job.locationId }, noteId: r.id, noteNo: r.docNo, amount: fromBill, at: new Date(), refType: "repair_job", refId: job.id });
    if (asPoints.gt(0)) await refreshPaid(tx, r.id);
    await syncDocumentCommissions(tx, session, doc.id);
    creditNote = { id: r.id, docNo: r.docNo };
  }
  // tag the refund payment(s) just made to this job (found by the note this refund wrote)
  await tx.update(s.payments).set({ refType: "repair_job", refId: job.id, locationId: job.locationId })
    .where(and(eq(s.payments.businessId, job.businessId), eq(s.payments.contactId, job.contactId), eq(s.payments.isRefund, true), eq(s.payments.note, note), isNull(s.payments.refType), eq(s.payments.createdBy, session.user.id)));
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "refunded", changes: { amount: amount.toFixed(2), note: input.note, creditNote: creditNote?.docNo ?? null, fromAdvance: fromAdvance.toFixed(2), fromBill: fromBill.toFixed(2), ...(asPoints.gt(0) ? { asPoints: asPoints.toFixed(2) } : {}) } });
  await logEvent(tx, session, job, null, `Refund ${amount.toFixed(2)} given back${asPoints.gt(0) ? `, ${asPoints.toFixed(2)} of it as points` : ""}${creditNote ? ` (credit note ${creditNote.docNo})` : " from the advance"}${input.note ? ` — ${input.note}` : ""}`);
  return { amount: amount.toFixed(2), /** the part given back as points */ asPoints: asPoints.toFixed(2), creditNote, left: Decimal.max(m.refundable.minus(amount), 0).toFixed(2) };
}

/**
 * What was paid on a job and what may still go back: the job's own advance still held, plus — on a final bill — the
 * money received on it less refunds already given on it (credit notes against the bill).
 */
async function refundable(tx: Tx, job: Pick<Job, "id" | "businessId">, doc: { id: number; status: string } | null) {
  const adv = await jobAdvance(tx, job.businessId, job.id);
  const advanceLeft = Decimal.max(new Decimal(adv.left), 0);
  if (doc?.status !== "final") return { received: new Decimal(adv.taken), refunded: new Decimal(adv.refunded), advanceLeft, refundable: advanceLeft };
  const [r] = await tx.execute<{ received: string; back: string }>(sql`select
    coalesce((select sum(amount) from payment_allocations where document_id = ${doc.id}), 0)::text as received,
    coalesce((select sum(pa.amount) from payment_allocations pa join documents rt on rt.id = pa.document_id where rt.parent_id = ${doc.id} and rt.type = 'sale_return' and rt.status = 'final'), 0)::text as back`);
  const received = new Decimal(r?.received ?? 0), back = new Decimal(r?.back ?? 0);
  return { received: received.plus(advanceLeft), refunded: Decimal.max(back, new Decimal(adv.refunded)), advanceLeft, refundable: advanceLeft.plus(Decimal.max(received.minus(back), 0)) };
}

/** Edit bill, up to the point of saving: rights, the new lines and discount, and what the bill will come to. */
async function editedBill(tx: Tx, session: Session, input: z.infer<typeof editBillSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  if (!can(session, "sale.update")) throw new AppError("You need permission: sale.update (edit a billed invoice)");
  if (job.status !== "delivered" || job.isInternal || !job.saleDocumentId) throw new AppError("Only a delivered job with a bill can be changed here", undefined, "CONFLICT");
  const cur = await currentLines(tx, job, "final");
  const wars = await lineWarranties(tx, job.saleDocumentId);
  const [doc] = await tx.select().from(s.documents).where(and(eq(s.documents.id, job.saleDocumentId), eq(s.documents.businessId, job.businessId)));
  const known = new Set(cur.map((l) => l.lineId)); const sent = [...input.lines.map((l) => l.lineId), ...input.removed];
  if (new Set(sent).size !== sent.length || sent.length !== known.size || sent.some((id) => !known.has(id))) throw new AppError("The bill was changed meanwhile — reload the job and try again", undefined, "CONFLICT");
  if (input.removed.length && !can(session, "repair.remove_parts")) throw new AppError("You need permission: repair.remove_parts");
  const lines: JobLine[] = []; const said: string[] = [];
  for (const c of cur) {
    const inp = input.lines.find((l) => l.lineId === c.lineId);
    if (!inp) { said.push(`removed ${c.name}`); continue; }
    const r = await changedLine(tx, session, job, c, inp);
    if (r.changed) {
      if (!can(session, "repair.add_parts")) throw new AppError("You need permission: repair.add_parts");
      said.push(`${c.name} ${r.said}`);
    }
    // the part's last day may have been set by hand (Change warranty): it stays unless its days change here
    const sameDays = (r.line.warrantyDays ?? null) === (c.input.warrantyDays ?? null);
    lines.push({ ...r.line, warrantyUntil: sameDays ? wars.get(c.lineId)?.until ?? null : null });
  }
  if (input.add.length && !can(session, "repair.add_parts")) throw new AppError("You need permission: repair.add_parts");
  const warnings: string[] = [];
  for (const a of input.add) {
    const r = await newLine(tx, session, job, a, lines);
    if (r.line.serials?.some((n) => lines.some((l) => l.serials?.includes(n)))) throw new AppError(`${r.line.serials[0]} is on the bill twice`, "serial");
    lines.push(r.line); said.push(`added ${r.name} × ${a.quantity}`);
    if (r.warning) warnings.push(r.warning);
  }
  if (!lines.length) throw new AppError("Keep at least one line on the bill. To take everything off, make a return on the bill.");
  // the job discount
  const typed = input.discountType !== undefined ? input.discountType : (job.discountType as "fixed" | "percentage" | null);
  const value = input.discountValue ?? Number(job.discountValue ?? 0);
  const discountType = typed && value > 0 ? typed : null, discountValue = discountType ? value : 0;
  const discChanged = (job.discountType ?? null) !== discountType || new Decimal(job.discountValue ?? 0).minus(discountValue).abs().gte(0.00005);
  if (discChanged) {
    if (!can(session, "repair.discount")) throw new AppError("You need permission: repair.discount", "discountValue");
    if (discountType === "percentage" && discountValue > 100) throw new AppError("A discount can't be more than 100%", "discountValue");
    said.push(discountType ? `job discount ${discText(discountType, discountValue)}` : "job discount removed");
  }
  // everything else on the bill stays as it is, its date too
  const sale = saleSchema.parse({ id: doc!.id, status: "final", subType: "repair", contactId: doc!.contactId, locationId: doc!.locationId, priceGroupId: doc!.priceGroupId, docDate: new Date(doc!.docDate).toISOString(), referenceNo: doc!.referenceNo, notes: doc!.notes,
    shippingCharges: doc!.shippingCharges ?? 0, otherCharges: doc!.otherCharges ?? [], staffNote: doc!.staffNote, lines, discountType, discountValue, payments: input.payments });
  const total = new Decimal(await saleTotalTx(tx, session, sale, new Date(doc!.docDate)));
  if (discountType === "fixed" && total.lt(0)) throw new AppError("The discount is more than the bill", "discountValue");
  return { job, doc: doc!, sale, lines, said, warnings, total, discChanged, discountType, discountValue };
}

/** The delivered job a repair bill belongs to, when this user may open it. */
export async function billJobId(session: Session, documentId: number): Promise<number | null> {
  const [j] = await (await getDb()).select().from(s.repairJobs).where(and(eq(s.repairJobs.businessId, session.business!.id), eq(s.repairJobs.saleDocumentId, documentId), eq(s.repairJobs.status, "delivered"), isNull(s.repairJobs.deletedAt))).limit(1);
  return j && canSeeJob(session, j) ? j.id : null;
}

/** Is Edit bill offered on this job? `why` = what locks the bill, for the job page (null = nothing to say). The save checks again. */
export async function billEditState(session: Session, job: Pick<Job, "status" | "isInternal" | "saleDocumentId" | "businessId">): Promise<{ can: boolean; why: string | null }> {
  const no = (why: string | null = null) => ({ can: false, why });
  if (job.status !== "delivered" || job.isInternal || !job.saleDocumentId || !can(session, "sale.update")) return no();
  return finalBillEditState(session, job.saleDocumentId);
}

/** What Edit bill would do: the new total, and what is left to collect or was paid too much. Nothing is saved. */
export async function previewBillEdit(tx: Tx, session: Session, input: z.infer<typeof editBillSchema>) {
  const b = await editedBill(tx, session, input);
  const diff = b.total.minus(b.doc.paidTotal), over = Decimal.max(diff.neg(), 0);
  // points come off first and go back as points (sale-post editFinalSaleTx): only the rest is money paid too much
  const asPoints = over.gt(0) ? Decimal.min(over, await pointsAllocated(tx, b.doc.id)) : new Decimal(0);
  return { changed: b.said.length > 0, was: new Decimal(b.doc.grandTotal).toFixed(2), total: b.total.toFixed(2), due: Decimal.max(diff, 0).toFixed(2), over: over.minus(asPoints).toFixed(2), asPoints: asPoints.toFixed(2), warnings: b.warnings };
}

/**
 * Edit bill: correct the parts, labour, prices and discount of a delivered job. The normal edit of a billed invoice does
 * the work (sale-post editFinalSaleTx: the edit window, returns, signed e-invoices, stock, commission, points); the bill
 * keeps its number and date and the job stays delivered. Money paid above the new total stays as the customer's advance,
 * or is given back now.
 */
export async function editBill(tx: Tx, session: Session, input: z.infer<typeof editBillSchema>) {
  const b = await editedBill(tx, session, input); const { job } = b;
  if (!b.said.length) throw new AppError("Nothing was changed on the bill");
  if (input.giveBack && !can(session, "payment.refund")) throw new AppError("You need permission: payment.refund");
  const r = await editFinalSaleTx(tx, session, b.sale);
  await stampCosts(tx, job, r.id, b.lines, localDay(job.deliveredAt ?? new Date(), session.business!.timeZone));
  if (b.discChanged) await tx.update(s.repairJobs).set({ discountType: b.discountType, discountValue: new Decimal(b.discountValue).toFixed(4), updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  const over = new Decimal(r.keptAsAdvance); let refunded = "0.00";
  if (input.giveBack && over.gt(0.004)) {
    const back = await refundContactTx(tx, session, { contactId: job.contactId, side: "customer", amount: over.toNumber(), paymentMethodId: input.giveBack.paymentMethodId, accountId: input.giveBack.accountId, paidAt: new Date().toISOString(), referenceNo: null, note: `Refund — repair job ${job.jobNo} · bill changed from ${new Decimal(b.doc.grandTotal).toFixed(2)} to ${new Decimal(r.grandTotal).toFixed(2)}`, documentId: null }, { locationId: job.locationId });
    await tx.update(s.payments).set({ refType: "repair_job", refId: job.id }).where(and(eq(s.payments.id, back.id), eq(s.payments.businessId, job.businessId)));
    refunded = back.amount;
  }
  const kept = over.minus(refunded).toFixed(2);
  const money = [Number(refunded) > 0 ? `${refunded} given back` : null, Number(kept) > 0 ? `${kept} kept as advance` : null, Number(r.pointsBack) > 0 ? `${r.pointsBack} given back as points` : null].filter(Boolean);
  await logEvent(tx, session, job, null, [`Bill ${r.docNo} changed: ${new Decimal(b.doc.grandTotal).toFixed(2)} → ${new Decimal(r.grandTotal).toFixed(2)}`, ...b.said, ...money, input.note].filter(Boolean).join(" · "));
  return { docNo: r.docNo, total: r.grandTotal, due: r.due, change: r.change, kept, refunded, pointsBack: r.pointsBack, warnings: b.warnings };
}

/** Internal (refurbish) job: nothing is billed — the parts leave stock and their cost plus labour goes onto the phone. */
async function deliverInternal(tx: Tx, session: Session, job: Job) {
  const bid = session.business!.id;
  let parts = new Decimal(0), labour = new Decimal(0);
  const docId = job.saleDocumentId;
  if (docId) {
    const rows = await billRows(tx, docId);
    const costs = await lineCosts(tx, docId);
    const targets = await stockTargetsFor(tx, bid, rows.map((r) => r.l.variationId));
    const vids = rows.map((r) => r.l.variationId);
    const labourCost = new Map<number, string>((vids.length ? await tx.select({ id: s.variations.id, cost: s.variations.purchasePriceExc }).from(s.variations).where(and(eq(s.variations.businessId, bid), inArray(s.variations.id, vids))) : []).map((v) => [v.id, v.cost ?? "0"] as [number, string]));
    const at = new Date();
    for (const r of rows) {
      const t = targets.get(r.l.variationId);
      const oc = costs.get(r.l.id);
      if (oc != null) { parts = parts.plus(new Decimal(oc).mul(r.l.quantity)); continue; } // outside part: what it cost the shop
      // labour goes onto the phone at what it costs the shop (the service item's cost price, usually 0: the staff are
      // paid through salaries), not at its sale price — that would raise stock value with income nobody earned (H8)
      if (!t) { labour = labour.plus(new Decimal(labourCost.get(r.l.variationId) ?? 0).mul(r.l.quantity)); continue; }
      // `refurbish_out`, not `adjustment_out`: the parts are not a loss — their cost moves onto the phone and reaches
      // cost of goods when the phone sells (review H8; reports/profit.ts counts adjustment_* as stock losses)
      const out = await issueStock(tx, { businessId: bid, locationId: job.locationId, variationId: t.variationId, productId: t.productId, documentId: docId, documentLineId: r.l.id, movedAt: at, createdBy: session.user.id,
        type: "refurbish_out", qty: new Decimal(r.l.quantity).mul(t.factor).toDecimalPlaces(4).toString(), allowNegative: false,
        serials: t.own && t.factor.eq(1) && r.l.serialNumbers?.length ? r.l.serialNumbers : undefined });
      parts = parts.plus(out.totalCost);
    }
    await cancelSaleTx(tx, session, docId, `Internal repair ${job.jobNo} — cost moved to the phone`);
  }
  const cost = parts.plus(labour);
  if (job.serialId) {
    const [ser] = await tx.select({ layerId: s.productSerials.layerId }).from(s.productSerials).where(and(eq(s.productSerials.id, job.serialId), eq(s.productSerials.businessId, bid)));
    if (cost.gt(0) && ser?.layerId) await addCostToLayer(tx, { businessId: bid, layerId: ser.layerId, amount: cost, documentId: docId, userId: session.user.id, note: `Refurbish ${job.jobNo}: parts ${parts.toFixed(2)} + labour ${labour.toFixed(2)}` });
    if (cost.gt(0)) await tx.update(s.usedDeviceDetails).set({ refurbishCost: sql`${s.usedDeviceDetails.refurbishCost} + ${cost.toFixed(4)}`, updatedAt: new Date() }).where(and(eq(s.usedDeviceDetails.serialId, job.serialId), eq(s.usedDeviceDetails.businessId, bid)));
    await setSerialStatus(tx, session, job.serialId, "in_stock", `Refurbish job ${job.jobNo} done`);
  }
  await tx.update(s.repairJobs).set({ status: "delivered", deliveredAt: new Date(), deliveredBy: session.user.id, isResolved: true, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await logEvent(tx, session, job, "delivered", `Refurbish done — ${cost.toFixed(2)} added to the phone's cost`);
  return { status: "delivered" as const, bill: null, warrantyUntil: null, warrantyNote: null, cost: cost.toFixed(2) };
}

/** Cancel / return unrepaired: the draft bill goes; an optional inspection charge is a small sale. Advance stays in the wallet. */
export async function cancelJob(tx: Tx, session: Session, input: z.infer<typeof cancelSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  await requireAccounts(tx, session.business!.id, job.locationId, input.payments ?? []);
  assertOpen(job);
  assertMove(job.status, input.as);
  const draft = job.saleDocumentId;
  if (draft) await saveDraft(tx, session, job, []);
  let bill: { id: number; docNo: string | null; due: string } | null = null;
  const charge = input.inspectionCharge ?? 0;
  if (charge > 0) {
    if (job.isInternal) throw new AppError("An internal job has no inspection charge", "inspectionCharge");
    const svc = await serviceProduct(tx, job.businessId, "repair_service");
    const walletAmount = (await batchAdvanceLeft(tx, job)).toNumber();
    const r = await saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "repair", contactId: job.contactId, locationId: job.locationId, notes: `Inspection — repair job ${job.jobNo}`,
      lines: [{ ...blankLine(), variationId: svc.variationId, quantity: 1, unitPrice: charge, description: "Inspection charge" }], payments: input.payments, walletAmount, walletPrefer: { refType: "repair_job", refIds: await sameBatchIds(tx, job) } }));
    bill = { id: r.id, docNo: r.docNo, due: r.due };
  } else if (input.payments.length) throw new AppError("Nothing to collect without an inspection charge", "payments");
  if (job.isInternal && job.serialId) await setSerialStatus(tx, session, job.serialId, "in_stock", `Refurbish job ${job.jobNo} ${input.as === "cancelled" ? "cancelled" : "closed"}`);
  await tx.update(s.repairJobs).set({ status: input.as, cancelReason: input.reason, saleDocumentId: bill?.id ?? null, isResolved: input.resolved ?? null, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await logEvent(tx, session, job, input.as, input.reason + (bill ? ` · inspection billed ${bill.docNo}` : "") + (input.resolved === false ? " · not resolved — follow up" : ""));
  return { status: input.as, bill };
}

/**
 * Write down that the customer claimed the warranty of a delivered job (repair.reopen). It can be claimed any number of
 * times while it runs: each is one row with its date, what was wrong and what was done. `newJob` keeps the item: a warranty
 * job is made as with Came back. A day before today needs repair.backdate.
 */
export async function claimWarranty(tx: Tx, session: Session, input: z.infer<typeof claimWarrantySchema>) {
  const job = await loadJob(tx, session, input.jobId);
  if (!can(session, "repair.reopen")) throw new AppError("You need permission: repair.reopen");
  if (job.status !== "delivered" || job.isInternal) throw new AppError("Only a delivered job has a warranty to claim", undefined, "CONFLICT");
  const now = today(session), day = input.claimedOn ?? now;
  if (day > now) throw new AppError("The claim date can't be in the future", "claimedOn");
  if (day < now && !can(session, "repair.backdate")) throw new AppError("You need permission to use an earlier date: repair.backdate", "claimedOn");
  if (day < localDay(job.deliveredAt ?? new Date(), session.business!.timeZone)) throw new AppError("The claim date can't be before the delivery date", "claimedOn");
  const wc = await warrantyCase(tx, job.businessId, day, { fromJob: job });
  if (!wc) throw new AppError(job.warrantyUntil && job.warrantyUntil < day ? `The warranty ended on ${fmtDay(job.warrantyUntil)}. Use Came back for a normal job.` : "This job has no warranty on that date. Use Came back for a normal job.", "claimedOn", "CONFLICT");
  const fresh = input.newJob ? await reopen(tx, session, { jobId: job.id, description: input.problem, claimDay: day }) : null;
  const workDone = fresh ? null : input.workDone;
  const [row] = await tx.insert(s.repairWarrantyClaims).values({ businessId: job.businessId, jobId: job.id, claimedOn: day, problem: input.problem, workDone, newJobId: fresh?.id ?? null, createdBy: session.user.id }).returning({ id: s.repairWarrantyClaims.id });
  const count = (await claimCounts(tx, job.businessId, session.business!.timeZone, [job.id])).get(job.id)?.count ?? 1;
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "warranty_claimed", changes: { claimedOn: day, problem: input.problem, workDone, newJob: fresh?.jobNo ?? null } });
  await logEvent(tx, session, job, null, `Warranty claimed on ${fmtDay(day)}: ${input.problem}${fresh ? ` · kept for repair, job ${fresh.jobNo}` : workDone ? ` · ${workDone}` : ""}`);
  return { id: row!.id, count, newJob: fresh ? { id: fresh.id, jobNo: fresh.jobNo } : null };
}

/** Take back a claim written by mistake (repair.edit_warranty). One with a warranty job goes when that job is deleted. */
export async function removeClaim(tx: Tx, session: Session, input: z.infer<typeof removeClaimSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  if (!can(session, "repair.edit_warranty")) throw new AppError("You need permission: repair.edit_warranty");
  const mine = and(eq(s.repairWarrantyClaims.id, input.claimId), eq(s.repairWarrantyClaims.jobId, job.id), eq(s.repairWarrantyClaims.businessId, job.businessId), isNull(s.repairWarrantyClaims.deletedAt));
  const [c] = await tx.select().from(s.repairWarrantyClaims).where(mine);
  if (!c) throw new AppError("This claim was already removed", undefined, "CONFLICT");
  if (c.newJobId) throw new AppError("A repair job was made for this claim. Delete that job if it was a mistake.", undefined, "CONFLICT");
  await tx.update(s.repairWarrantyClaims).set({ deletedAt: new Date(), updatedAt: new Date() }).where(mine);
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "warranty_claim_removed", changes: { claimedOn: c.claimedOn, problem: c.problem, workDone: c.workDone, reason: input.reason } });
  await logEvent(tx, session, job, null, `Warranty claim of ${fmtDay(c.claimedOn)} removed: ${input.reason}`);
  return { id: c.id };
}

/** The device came back: a new job linked to the delivered one; under warranty while the old job's warranty runs. */
export async function reopen(tx: Tx, session: Session, input: { jobId: number; problems?: string[]; description?: string | null; promisedAt?: string | null; technicianId?: number | null; /** the day the warranty is claimed (claimWarranty), else today */ claimDay?: string }) {
  const job = await loadJob(tx, session, input.jobId);
  if (isOpenStatus(job.status)) throw new AppError("This job is still open — it can come back once it is delivered or closed", undefined, "CONFLICT");
  if (job.isInternal) throw new AppError("An internal job can't come back — start a new refurbish job", undefined, "CONFLICT");
  // under warranty while the job's own warranty runs, or a part's (a battery fitted with 6 months), or the phone's product warranty
  const wc = await warrantyCase(tx, job.businessId, input.claimDay ?? today(session), { fromJob: job, imei: job.imei });
  const warranty = !!wc;
  const partOnly = wc?.kind === "repair" && !wc.jobCovered ? ` · part warranty: ${wc.parts.map((p) => `${p.name} till ${p.until}`).join(", ")}` : "";
  const technicianId = input.technicianId !== undefined && can(session, "repair.assign_technician") ? input.technicianId : job.technicianId;
  await assertTechnician(tx, session, technicianId);
  const fresh = await insertJob(tx, session, {
    locationId: job.locationId, contactId: job.contactId, isInternal: false, productId: job.productId, serialId: job.serialId, imei: job.imei, imei2: job.imei2, brand: job.brand, model: job.model, colour: job.colour, deviceType: job.deviceType, itemDetails: job.itemDetails,
    problems: input.problems?.length ? input.problems : job.problems, description: (input.description ? `${input.description} (came back — ${job.jobNo})` : `Came back — ${job.jobNo}`) + partOnly,
    accessoriesIn: [], risks: [], condition: {}, lockType: job.lockType, lockSecret: job.lockSecret,
    promisedAt: input.promisedAt ? atLocalDate(input.promisedAt, session.business!.timeZone) : null,
    technicianId, status: "received", isWarranty: warranty, warrantyKind: wc?.kind ?? null, reopenedFromJobId: job.id,
  });
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: fresh.id, action: "reopened", changes: { from: job.jobNo, warranty } });
  await logEvent(tx, session, job, null, `Came back as ${fresh.jobNo}${warranty ? " (warranty)" : ""}`);
  if (wc) await logEvent(tx, session, fresh, null, `Warranty job — ${warrantyCaseText(wc)}`);
  return { id: fresh.id, jobNo: fresh.jobNo, isWarranty: warranty, warrantyKind: wc?.kind ?? null };
}

/** Delete a job taken in by mistake: still received, no parts / labour, no money (repair.delete). */
export async function deleteJob(tx: Tx, session: Session, input: { jobId: number; reason: string }) {
  const job = await loadJob(tx, session, input.jobId);
  if (job.status !== "received") throw new AppError("Only a job still in Received can be deleted — cancel it instead", undefined, "CONFLICT");
  if (job.saleDocumentId) throw new AppError("This job has parts or labour — remove them first, or cancel the job", undefined, "CONFLICT");
  const adv = await jobAdvance(tx, job.businessId, job.id);
  if (Number(adv.taken) > 0) throw new AppError("An advance was taken on this job — cancel it instead (the advance stays in the wallet)", undefined, "CONFLICT");
  const [back] = await tx.select({ id: s.repairJobs.id }).from(s.repairJobs).where(and(eq(s.repairJobs.businessId, job.businessId), eq(s.repairJobs.reopenedFromJobId, job.id), isNull(s.repairJobs.deletedAt))).limit(1);
  if (back) throw new AppError("Another job came back from this one — it can't be deleted", undefined, "CONFLICT");
  await tx.update(s.repairJobs).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  // taken in by mistake: the warranty claim it was made for goes too
  await tx.update(s.repairWarrantyClaims).set({ deletedAt: new Date(), updatedAt: new Date() }).where(and(eq(s.repairWarrantyClaims.newJobId, job.id), eq(s.repairWarrantyClaims.businessId, job.businessId), isNull(s.repairWarrantyClaims.deletedAt)));
  if (job.isInternal && job.serialId) await setSerialStatus(tx, session, job.serialId, "in_stock", `Refurbish job ${job.jobNo} deleted`);
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "deleted", changes: { jobNo: job.jobNo, reason: input.reason } });
  return { id: job.id };
}

// ───────────────────────────── batches ─────────────────────────────
export const batchStatusSchema = z.object({ jobId: z.coerce.number().int(), to: z.enum(REPAIR_OPEN), note: optText(500), at: optText(40), resolved: z.boolean().optional() });
export const addToBatchSchema = z.object({ jobId: z.coerce.number().int(), device: deviceSchema });
export const linkToBatchSchema = z.object({ jobId: z.coerce.number().int(), otherJobId: z.coerce.number().int() });
/** `advance`: where the removed job's unused advance goes — stays with the batch (default) or leaves with the job. */
export const removeFromBatchSchema = z.object({ jobId: z.coerce.number().int(), advance: z.enum(["batch", "job"]).default("batch") });
export const deliverBatchSchema = z.object({ jobId: z.coerce.number().int(), payments: moneyLinesSchema, /** loyalty points to use over the ready jobs' bills */ points: pointsIn.default(0), ...warrantyIn });

async function batchJobs(tx: Tx, job: Pick<Job, "businessId" | "batchNo">) {
  if (!job.batchNo) return [] as Job[];
  return tx.select().from(s.repairJobs).where(and(eq(s.repairJobs.businessId, job.businessId), eq(s.repairJobs.batchNo, job.batchNo), isNull(s.repairJobs.deletedAt))).orderBy(asc(s.repairJobs.id)).for("update");
}

/**
 * "Apply to all in batch": every device of the batch that can make the move moves; the rest are listed with the reason
 * (closed, already there, a move the map doesn't allow, or a job this user can't see).
 */
export async function batchChangeStatus(tx: Tx, session: Session, input: { jobId: number; to: RepairStatus; note?: string | null; at?: string | null; resolved?: boolean }) {
  const job = await loadJob(tx, session, input.jobId);
  if (!job.batchNo) throw new AppError("This job is not in a batch", undefined, "CONFLICT");
  if (!isOpenStatus(input.to)) throw new AppError("Deliver and Cancel go job by job", undefined, "CONFLICT");
  const L = statusLabels(repairSettings(session.business!.settings));
  const moved: Array<{ id: number; jobNo: string }> = []; const skipped: Array<{ id: number; jobNo: string; reason: string }> = [];
  for (const j of await batchJobs(tx, job)) {
    const why = !canSeeJob(session, j) ? "not one of your jobs"
      : !isOpenStatus(j.status) ? `closed (${L[j.status] ?? j.status})`
      : j.status === input.to ? `already ${L[j.status] ?? j.status}`
      : !canMove(j.status, input.to) ? `can't go from ${L[j.status] ?? j.status} to ${L[input.to] ?? input.to}` : null;
    if (why) { skipped.push({ id: j.id, jobNo: j.jobNo, reason: why }); continue; }
    await changeStatus(tx, session, { jobId: j.id, to: input.to, note: input.note ? `${input.note} (whole batch)` : "Whole batch", at: input.at, resolved: input.resolved });
    moved.push({ id: j.id, jobNo: j.jobNo });
  }
  return { moved, skipped };
}

/** A new device of the same customer joins this job's batch (a single job becomes a batch, numbered after it). */
export async function addDeviceToBatch(tx: Tx, session: Session, input: z.infer<typeof addToBatchSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  if (job.isInternal) throw new AppError("A refurbish job has no batch", undefined, "CONFLICT");
  const bid = session.business!.id; const d = input.device;
  await assertProduct(tx, session, d.productId);
  const named = await jobBrandModel(tx, session, { ...d, contactId: job.contactId });
  const batchNo = await ensureBatch(tx, session, job);
  const ours = await soldSerial(tx, bid, d.imei);
  const fresh = await insertJob(tx, session, {
    locationId: job.locationId, batchNo, contactId: job.contactId, isInternal: false,
    productId: d.productId ?? ours?.productId ?? null, serialId: ours?.id ?? null,
    imei: d.imei ? normaliseSerial(d.imei) : null, imei2: d.imei2 ? normaliseSerial(d.imei2) : null, brand: named.brand, model: named.model, colour: d.colour,
    problems: d.problems, description: d.description, accessoriesIn: d.accessoriesIn, risks: d.risks, condition: d.condition,
    lockType: d.lockSecret ? d.lockType : "none", lockSecret: await sealLock(d.lockType, d.lockSecret),
    estimate: money4(d.estimate), promisedAt: job.promisedAt, technicianId: job.technicianId, notes: d.notes, refNo: d.refNo, status: "received", waUpdates: d.waUpdates, ...intakeWarranty(d),
    deviceType: d.deviceType, itemDetails: cleanDetails(itemTypeOf(repairSettings(session.business!.settings).itemTypes, d.deviceType), d.itemDetails), missingItems: d.missingItems, priority: d.priority,
  });
  await addCharges(tx, session, fresh, d);
  await learnChips(tx, session, [d]);
  await learnModels(tx, session, [d]);
  await logEvent(tx, session, job, null, `Item added to batch ${batchNo}: ${fresh.jobNo}`);
  await auditLog(tx, { businessId: bid, userId: session.user.id, entity: "repair_job", entityId: fresh.id, action: "created", changes: { jobNo: fresh.jobNo, batchNo, addedTo: job.jobNo } });
  return { id: fresh.id, jobNo: fresh.jobNo, batchNo };
}

async function ensureBatch(tx: Tx, session: Session, job: Job) {
  if (job.batchNo) return job.batchNo;
  await tx.update(s.repairJobs).set({ batchNo: job.jobNo, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  job.batchNo = job.jobNo;
  return job.jobNo;
}

/** Another open job of the same customer joins this batch. Its own advance joins the batch's shared money. */
export async function linkJobToBatch(tx: Tx, session: Session, input: z.infer<typeof linkToBatchSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  if (input.otherJobId === job.id) throw new AppError("Pick another job", "otherJobId");
  const other = await loadJob(tx, session, input.otherJobId);
  if (!isOpenStatus(other.status)) throw new AppError(`${other.jobNo} is closed — only an open job can join`, "otherJobId", "CONFLICT");
  if (other.contactId !== job.contactId) throw new AppError(`${other.jobNo} belongs to another customer`, "otherJobId");
  if (other.isInternal || job.isInternal) throw new AppError("A refurbish job has no batch", "otherJobId");
  if (other.batchNo && other.batchNo === job.batchNo) throw new AppError(`${other.jobNo} is already in this batch`, "otherJobId", "CONFLICT");
  if (other.batchNo) throw new AppError(`${other.jobNo} is in batch ${other.batchNo} — remove it from there first`, "otherJobId", "CONFLICT");
  const batchNo = await ensureBatch(tx, session, job);
  await tx.update(s.repairJobs).set({ batchNo, updatedAt: new Date() }).where(eq(s.repairJobs.id, other.id));
  await logEvent(tx, session, other, null, `Joined batch ${batchNo}`);
  await logEvent(tx, session, job, null, `${other.jobNo} joined batch ${batchNo}`);
  return { batchNo };
}

/**
 * Take a job out of its batch. The batch's advances are shared (Deliver draws on every batch job's advance), so the
 * removed job's unused advance either stays with the batch — moved onto the first other open job — or leaves with the
 * job. A batch left with one job is no batch any more.
 */
export async function removeFromBatch(tx: Tx, session: Session, input: z.infer<typeof removeFromBatchSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  if (!job.batchNo) throw new AppError("This job is not in a batch", undefined, "CONFLICT");
  const batchNo = job.batchNo;
  const others = (await batchJobs(tx, job)).filter((j) => j.id !== job.id);
  let moved = new Decimal(0); let movedTo: string | null = null;
  const keep = others.find((j) => isOpenStatus(j.status));
  if (input.advance === "batch" && keep) {
    // only payments with money still unused move; the allocations stay on the payment, so applied money is untouched
    const pays = await tx.execute<{ id: number; left: string }>(sql`
      select p.id::int as id, (p.amount - p.opening_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0))::text as "left"
        from payments p
       where p.business_id = ${job.businessId} and p.purpose = 'payment' and p.direction = 'in' and not p.is_refund and p.deleted_at is null
         and p.ref_type = 'repair_job' and p.ref_id = ${job.id} for update`);
    for (const p of pays) {
      if (!(Number(p.left) > 0.00005)) continue;
      await tx.update(s.payments).set({ refId: keep.id }).where(and(eq(s.payments.id, p.id), eq(s.payments.businessId, job.businessId)));
      moved = moved.plus(p.left);
    }
    if (moved.gt(0)) movedTo = keep.jobNo;
    // refunds given from this job's advance go with the advance they came out of
    if (moved.gt(0)) await tx.update(s.payments).set({ refId: keep.id }).where(and(eq(s.payments.businessId, job.businessId), eq(s.payments.refType, "repair_job"), eq(s.payments.refId, job.id), eq(s.payments.isRefund, true),
      sql`not exists (select 1 from payment_allocations a where a.payment_id = ${s.payments.id})`));
  }
  await tx.update(s.repairJobs).set({ batchNo: null, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  if (others.length === 1) await tx.update(s.repairJobs).set({ batchNo: null, updatedAt: new Date() }).where(eq(s.repairJobs.id, others[0]!.id));
  const note = `Removed from batch ${batchNo}${movedTo ? ` — advance ${moved.toFixed(2)} stays with the batch (${movedTo})` : ""}`;
  await logEvent(tx, session, job, null, note);
  if (keep) await logEvent(tx, session, keep, null, `${job.jobNo} left batch ${batchNo}${movedTo ? ` — its advance ${moved.toFixed(2)} moved here` : ""}`);
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "batch_removed", changes: { batchNo, advanceMoved: moved.toFixed(2), movedTo } });
  return { batchNo, advanceMoved: moved.toFixed(2), movedTo, disbanded: others.length <= 1 };
}

/** Per job of the batch: bill total, paid and pending, plus the batch's shared advance (Deliver whole batch reads this). */
async function batchMoney(tx: Tx, session: Session, job: Pick<Job, "businessId" | "batchNo">) {
  if (!job.batchNo) return null;
  const rows = await tx.execute<{ id: number; job_no: string; status: RepairStatus; brand: string | null; model: string | null; total: string; paid: string; doc_status: string | null; location_id: number; technician_id: number | null; created_by: number; is_internal: boolean }>(sql`
    select j.id::int as id, j.job_no, j.status, j.brand, j.model, coalesce(d.grand_total, 0)::text as total, (case when d.status = 'final' then d.paid_total else 0 end)::text as paid, d.status as doc_status,
           j.location_id::int as location_id, j.technician_id::int as technician_id, j.created_by::int as created_by, j.is_internal
      from repair_jobs j left join documents d on d.id = j.sale_document_id
     where j.business_id = ${job.businessId} and j.batch_no = ${job.batchNo} and j.deleted_at is null order by j.id`);
  let advanceLeft = new Decimal(0);
  for (const r of rows) advanceLeft = advanceLeft.plus((await jobAdvance(tx, job.businessId, r.id)).left);
  advanceLeft = Decimal.max(advanceLeft, 0);
  const jobs = rows.filter((r) => canSeeJob(session, { locationId: r.location_id, technicianId: r.technician_id, createdBy: r.created_by })).map((r) => {
    const total = new Decimal(r.total), paid = new Decimal(r.paid);
    const counts = r.status !== "cancelled" && r.status !== "returned_unrepaired";
    return { id: r.id, jobNo: r.job_no, status: r.status, device: [r.brand, r.model].filter(Boolean).join(" ") || "Item", total: total.toFixed(2), paid: paid.toFixed(2),
      pending: (counts ? Decimal.max(total.minus(paid), 0) : new Decimal(0)).toFixed(2), final: r.doc_status === "final", ready: r.status === "ready" && !r.is_internal };
  });
  const sum = (k: "total" | "paid" | "pending") => jobs.reduce((a, j) => a.plus(j[k]), new Decimal(0));
  const pending = sum("pending");
  const readyDue = jobs.filter((j) => j.ready).reduce((a, j) => a.plus(j.pending), new Decimal(0));
  return {
    batchNo: job.batchNo, jobs,
    total: sum("total").toFixed(2), paid: sum("paid").toFixed(2), advanceLeft: advanceLeft.toFixed(2),
    /** still to pay after the shared advance */
    pending: Decimal.max(pending.minus(advanceLeft), 0).toFixed(2),
    readyCount: jobs.filter((j) => j.ready).length,
    /** to collect when every ready job is delivered now */
    readyDue: Decimal.max(readyDue.minus(advanceLeft), 0).toFixed(2),
  };
}

/** Open jobs of the job's customer that are in no batch (the "Link a job" picker). */
export async function batchCandidates(session: Session, jobId: number) {
  const db = await getDb();
  const [job] = await db.select().from(s.repairJobs).where(and(eq(s.repairJobs.id, jobId), eq(s.repairJobs.businessId, session.business!.id), isNull(s.repairJobs.deletedAt)));
  if (!job || !canSeeJob(session, job)) return [];
  const rows = await db.select({ id: s.repairJobs.id, jobNo: s.repairJobs.jobNo, brand: s.repairJobs.brand, model: s.repairJobs.model, status: s.repairJobs.status, locationId: s.repairJobs.locationId, technicianId: s.repairJobs.technicianId, createdBy: s.repairJobs.createdBy })
    .from(s.repairJobs).where(and(eq(s.repairJobs.businessId, job.businessId), eq(s.repairJobs.contactId, job.contactId), isNull(s.repairJobs.deletedAt), isNull(s.repairJobs.batchNo),
      eq(s.repairJobs.isInternal, false), sql`${s.repairJobs.id} <> ${job.id}`, sql`${s.repairJobs.status} in ${OPEN_SQL}`)).orderBy(desc(s.repairJobs.id)).limit(50);
  return rows.filter((r) => canSeeJob(session, r)).map((r) => ({ id: r.id, jobNo: r.jobNo, device: [r.brand, r.model].filter(Boolean).join(" ") || "Item", status: r.status }));
}

/**
 * "Deliver whole batch": the money comes in once — as an advance on the batch — and each ready job is then delivered
 * the normal way, paying its bill from the batch's shared advance (the wallet). What the money doesn't cover stays due
 * on the last bills, exactly as a part payment at Deliver would. Loyalty points go on the first bills first, each within
 * its own limit (splitPoints), and every bill keeps room for its points when it takes from the shared advance.
 */
export async function deliverBatch(tx: Tx, session: Session, input: z.infer<typeof deliverBatchSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  if (!job.batchNo) throw new AppError("This job is not in a batch", undefined, "CONFLICT");
  const ready = (await batchJobs(tx, job)).filter((j) => j.status === "ready" && !j.isInternal && canSeeJob(session, j));
  if (!ready.length) throw new AppError("No job in this batch is ready", undefined, "CONFLICT");
  const m = (await batchMoney(tx, session, job))!;
  const lines = input.payments.filter((p) => p.amount > 0);
  const paying = lines.reduce((a, p) => a.plus(p.amount), new Decimal(0));
  const bills = m.jobs.filter((j) => j.ready), dues = duesAfterAdvance(bills.map((j) => j.pending), m.advanceLeft);
  const split = input.points ? await splitPointsTx(tx, session, { contactId: job.contactId, points: input.points, dues }) : [];
  const toPay = split.reduce((a, p) => a.minus(p.value), new Decimal(m.readyDue));
  if (paying.gt(toPay.plus(0.005))) throw new AppError(`That is more than the ready jobs come to (${toPay.toFixed(2)})`, "amount");
  for (const p of lines) await takeMoney(tx, session, { ...p, contactId: job.contactId, locationId: ready[0]!.locationId, purpose: "payment", refType: "repair_job", refId: ready[0]!.id, note: `Batch ${job.batchNo} — paid at delivery` });
  const out: Array<{ id: number; jobNo: string; bill: { id: number; docNo: string | null; due: string } | null }> = [];
  let spentBefore = new Decimal(0);
  for (const j of ready) {
    const i = bills.findIndex((b) => b.id === j.id), part = split[i];
    const share = part?.points.gt(0) ? { value: part.value, spentBefore, advance: new Decimal(bills[i]!.pending).minus(dues[i]!), wallet: new Decimal(bills[i]!.pending).minus(part.value) } : undefined;
    const r = await deliver(tx, session, deliverSchema.parse({ jobId: j.id, payments: [], points: share ? part!.points.toNumber() : 0, warrantyDays: input.warrantyDays, warrantyUntil: input.warrantyUntil, warrantyNote: input.warrantyNote }), share);
    if (share) spentBefore = spentBefore.plus(part!.points);
    out.push({ id: j.id, jobNo: j.jobNo, bill: r.bill ? { id: r.bill.id, docNo: r.bill.docNo, due: r.bill.due } : null });
  }
  return { delivered: out, paid: paying.toFixed(2) };
}

/** A WhatsApp message was opened for the customer: kept on the timeline (click-to-chat can't confirm it was sent). */
export async function logMessage(tx: Tx, session: Session, input: { jobId: number; event: string }) {
  const job = await loadJob(tx, session, input.jobId);
  await logEvent(tx, session, job, null, `WhatsApp message opened: ${input.event.replace(/_/g, " ")}`);
  return { ok: true };
}

export async function rotateToken(tx: Tx, session: Session, input: { jobId: number }) {
  const job = await loadJob(tx, session, input.jobId);
  const token = `${await linkBusiness(tx, job.businessId)}-${newPublicToken()}`;
  await tx.update(s.repairJobs).set({ publicToken: token, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "token_rotated", changes: {} });
  return { token };
}

/** The PIN / password / pattern — only here, logged every time. */
export async function revealLock(tx: Tx, session: Session, input: { jobId: number }) {
  const job = await loadJob(tx, session, input.jobId);
  if (job.lockType === "none" || !job.lockSecret) return { lockType: "none", secret: null as string | null };
  let secret: string;
  try { secret = await open(job.lockSecret); } catch { throw new AppError("The lock can't be read on this install (encryption key missing or changed)"); }
  await auditLog(tx, { businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "lock_revealed", changes: { lockType: job.lockType } });
  return { lockType: job.lockType, secret };
}

// ───────────────────────────── reads ─────────────────────────────
export const REPAIR_TABS = ["all", "open", "waiting_parts", "ready", "overdue", "delivered", "cancelled", "follow_up"] as const;
export type RepairTab = (typeof REPAIR_TABS)[number];
const OPEN_SQL = sql.raw(`('${REPAIR_OPEN.join("','")}')`);
const tabSql = (tab: RepairTab) => ({
  all: sql`true`,
  open: sql`j.status in ${OPEN_SQL}`,
  waiting_parts: sql`j.status = 'waiting_parts'`,
  ready: sql`j.status = 'ready'`,
  overdue: sql`(j.status in ${OPEN_SQL} and j.status <> 'ready' and j.promised_at < now())`,
  delivered: sql`j.status = 'delivered'`,
  cancelled: sql`j.status in ('cancelled','returned_unrepaired')`,
  // marked "not resolved" and the device has not come back as a new job yet
  follow_up: sql`(j.is_resolved = false and not exists (select 1 from repair_jobs b where b.reopened_from_job_id = j.id and b.deleted_at is null))`,
})[tab];

/** Jobs this user may see (alias `j`): the list, its filters and the repair customer picker (lookups.ts). */
export const repairScopeSql = (session: Session) => scopeSql(session);
function scopeSql(session: Session) {
  const me = session.user.id; const sc = repairScope(session);
  const loc = can(session, "location.access_all") ? sql`` : session.locationIds.length ? sql`and j.location_id in ${session.locationIds}` : sql`and false`;
  const who = sc === "all" ? sql`` : sc === "assigned" ? sql`and j.technician_id = ${me}` : sc === "own" ? sql`and (j.created_by = ${me} or j.technician_id = ${me})` : sql`and false`;
  return sql`j.business_id = ${session.business!.id} and j.deleted_at is null ${loc} ${who}`;
}
/** The job's own advance still held: unused advance less what was refunded out of it (repair-money.ts). */
/** Every job of the business (for things that are not private to a technician: brand / model suggestions). */
const scopeSqlAll = (session: Session) => sql`j.business_id = ${session.business!.id} and j.deleted_at is null`;
const ADV_LEFT = sql`greatest(coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)) from payments p
  where p.business_id = j.business_id and p.ref_type = 'repair_job' and p.ref_id = j.id and p.purpose = 'payment' and p.direction = 'in' and not p.is_refund and p.deleted_at is null), 0)
  - coalesce((select sum(x.from_advance) from ${JOB_REFUNDS_SQL(sql`j.id`, sql`j.business_id`)} x), 0), 0)`;
const REFUNDED = sql`coalesce((select sum(x.amount) from ${JOB_REFUNDS_SQL(sql`j.id`, sql`j.business_id`)} x), 0)`;

export type RepairListRow = { id: number; jobNo: string; batchNo: string | null; createdAt: string; status: RepairStatus; promisedAt: string | null; deviceType: string; brand: string | null; model: string | null; imei: string | null; problems: string[];
  isWarranty: boolean; isInternal: boolean; customer: string; mobile: string; technician: string | null; total: string; due: string; overdue: boolean;
  /** money received (on the final bill, else the advance taken) and what was given back */
  paid: string; refunded: string; isResolved: boolean | null; warrantyUntil: string | null; warrantyKind: string | null; billFinal: boolean; /** times the job's warranty was claimed */ claims: number;
  /** the branch it is at now */ locationId: number; branch: string;
  /** the job's bill and customer, for "Take payment" on the row */ saleId: number | null; billNo: string | null; contactId: number;
  /** the customer's shop or company, when it is not the name already shown */ business: string | null; /** discount on the job's bill */ discount: string;
  /** the customer's stars for this job (1–5); everyone's with feedback.view_all_staff, else one's own jobs' with feedback.view */ rating: number | null };
/** paid / part paid / due / refunded — how a job's money stands (list row, job page badge). */
export function payState(r: { total: string | number; due: string | number; paid: string | number; refunded: string | number }): { key: "refunded" | "part_refunded" | "paid" | "part_paid" | "due" | "none"; label: string } {
  const total = Number(r.total), due = Number(r.due), paid = Number(r.paid), back = Number(r.refunded);
  if (back > 0.005) return back + 0.005 >= paid ? { key: "refunded", label: "Refunded" } : { key: "part_refunded", label: "Part refunded" };
  if (total > 0.005 && due <= 0.005) return { key: "paid", label: "Paid" };
  if (due > 0.005 && paid > 0.005) return { key: "part_paid", label: "Part paid" };
  if (due > 0.005) return { key: "due", label: "Due" };
  return paid > 0.005 ? { key: "part_paid", label: "Advance" } : { key: "none", label: "" };
}

/** List / board filter: a technician id, "me", or "none" (unassigned). */
function techSql(session: Session, tech: string | undefined) {
  if (!tech) return sql``;
  if (tech === "none") return sql`and j.technician_id is null`;
  const id = tech === "me" ? session.user.id : Number(tech);
  return Number.isInteger(id) && id > 0 ? sql`and j.technician_id = ${id}` : sql``;
}
const locSql = (locationId: number | null | undefined) => (locationId ? sql`and j.location_id = ${locationId}` : sql``);

/** Due on a job: the final bill's balance, or the draft's total less the job's own unused advance. Needs `d` joined. */
const DUE_SQL = sql`(case when d.status = 'final' then greatest(d.grand_total - d.paid_total, 0) else greatest(coalesce(d.grand_total, 0) - ${ADV_LEFT}, 0) end)`;
/** money taken on the job: on its final bill, else its advances */
const PAID_SQL = sql`(case when d.status = 'final' then coalesce((select sum(a.amount) from payment_allocations a where a.document_id = d.id), 0)
                 else coalesce((select sum(p.amount) from payments p where p.business_id = j.business_id and p.ref_type = 'repair_job' and p.ref_id = j.id and p.purpose = 'payment' and p.direction = 'in' and not p.is_refund and p.deleted_at is null), 0) end)`;

export type RepairListFilters = { tech?: string; locationId?: number | null;
  /** claims = warranty jobs (came back / product claim) · claimed = delivered jobs whose warranty was used · active = delivered and still under warranty · ending = ends within 7 days · intake = the customer's own warranty; true = claims */
  warranty?: boolean | string;
  from?: string; to?: string; due?: boolean; /** unpaid = nothing taken · part = something taken, more due · paid = nothing more due */ pay?: string; problem?: string; contactId?: number | null; /** item type key */ item?: string;
  /** yes = marked resolved, no = marked not resolved */
  resolved?: string };
function warrantySql(session: Session, w: boolean | string | undefined) {
  const td = today(session);
  if (w === true || w === "1" || w === "claims") return sql`and j.is_warranty`;
  if (w === "claimed") return sql`and exists (select 1 from ${claimRowsSql(session.business!.id, session.business!.timeZone)} w where w.job_id = j.id)`;
  if (w === "active") return sql`and j.status = 'delivered' and (j.warranty_until >= ${td}::date or exists (select 1 from repair_line_warranties w where w.job_id = j.id and w.warranty_until >= ${td}::date))`;
  if (w === "ending") return sql`and j.status = 'delivered' and j.warranty_until >= ${td}::date and j.warranty_until <= ${td}::date + 7`;
  if (w === "intake") return sql`and j.intake_warranty`;
  return sql``;
}
const PAY_SQL: Record<string, SQL> = {
  unpaid: sql`(${DUE_SQL} > 0.005 and ${PAID_SQL} <= 0.005)`, part: sql`(${DUE_SQL} > 0.005 and ${PAID_SQL} > 0.005)`, paid: sql`(coalesce(d.grand_total, 0) > 0.005 and ${DUE_SQL} <= 0.005)`,
};
/** The list's extra filters (all kept in the URL): received between from / to (shop days), payment due, a problem chip, customer, location. */
function listFilterSql(session: Session, q: RepairListFilters) {
  return sql`${techSql(session, q.tech)} ${locSql(q.locationId)} ${warrantySql(session, q.warranty)}
    ${q.resolved === "yes" ? sql`and j.is_resolved = true` : q.resolved === "no" ? sql`and j.is_resolved = false` : sql``}
    and ${shopDaysWhere(session.business, sql`j.created_at`, q.from, q.to)}
    ${q.due ? sql`and not j.is_internal and j.status not in ('cancelled','returned_unrepaired') and ${DUE_SQL} > 0.005` : sql``}
    ${q.pay && PAY_SQL[q.pay] ? sql`and not j.is_internal and ${PAY_SQL[q.pay]}` : sql``}
    ${q.problem ? sql`and ${q.problem} = any(j.problems)` : sql``}
    ${q.item ? sql`and j.device_type = ${q.item}` : sql``}
    ${q.contactId ? sql`and j.contact_id = ${q.contactId}` : sql``}`;
}

export async function listJobs(session: Session, q: { tab?: string; q?: string; page?: number; pageSize?: number } & RepairListFilters) {
  const db = await getDb();
  const tab: RepairTab = (REPAIR_TABS as readonly string[]).includes(q.tab ?? "") ? (q.tab as RepairTab) : "open";
  const term = (q.q ?? "").trim();
  const like = `%${term}%`;
  const search = term ? sql`and (j.job_no ilike ${like} or j.batch_no ilike ${like} or j.imei ilike ${`%${normaliseSerial(term)}%`} or j.imei_2 ilike ${`%${normaliseSerial(term)}%`} or j.ref_no ilike ${like} or c.display_name ilike ${like} or c.mobile ilike ${like} or j.model ilike ${like} or j.brand ilike ${like})` : sql``;
  const size = q.pageSize ?? 50; const page = Math.max(1, q.page ?? 1);
  const filters = listFilterSql(session, q);
  const base = sql`from repair_jobs j join contacts c on c.id = j.contact_id left join documents d on d.id = j.sale_document_id where ${scopeSql(session)} ${search} ${filters}`;
  const [counts] = await db.execute<Record<RepairTab, number>>(sql`select count(*)::int as "all",
      count(*) filter (where ${tabSql("open")})::int as open, count(*) filter (where ${tabSql("waiting_parts")})::int as waiting_parts,
      count(*) filter (where ${tabSql("ready")})::int as ready, count(*) filter (where ${tabSql("overdue")})::int as overdue,
      count(*) filter (where ${tabSql("delivered")})::int as delivered, count(*) filter (where ${tabSql("cancelled")})::int as cancelled,
      count(*) filter (where ${tabSql("follow_up")})::int as follow_up ${base}`);
  const rows = await db.execute<RepairListRow>(sql`
    select j.id::int as id, j.job_no as "jobNo", j.batch_no as "batchNo", j.created_at::text as "createdAt", j.status, j.promised_at::text as "promisedAt", j.device_type as "deviceType", j.brand, j.model, j.imei, j.problems,
           j.is_warranty as "isWarranty", j.is_internal as "isInternal", c.display_name as customer, c.mobile,
           nullif(trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), '') as technician,
           coalesce(d.grand_total, 0)::text as total,
           ${DUE_SQL}::text as due,
           (j.status in ${OPEN_SQL} and j.status <> 'ready' and j.promised_at < now()) as overdue,
           ${PAID_SQL}::text as paid,
           ${REFUNDED}::text as refunded, j.is_resolved as "isResolved", j.warranty_until::text as "warrantyUntil", j.warranty_kind as "warrantyKind", coalesce(d.status = 'final', false) as "billFinal",
           d.id::int as "saleId", d.doc_no as "billNo", j.contact_id::int as "contactId",
           nullif(nullif(trim(c.business_name), ''), c.display_name) as business, coalesce(d.discount_amount, 0)::text as discount, j.location_id::int as "locationId", loc.name as branch,
           ${can(session, "feedback.view_all_staff") || can(session, "feedback.view") ? sql`(select f.rating::int from feedback f where f.business_id = j.business_id and f.source = 'repair' and f.source_id = j.id and f.submitted_at is not null${can(session, "feedback.view_all_staff") ? sql`` : sql` and f.staff_user_id = ${session.user.id}`})` : sql`null::int`} as rating
      from repair_jobs j join contacts c on c.id = j.contact_id join locations loc on loc.id = j.location_id
      left join users u on u.id = j.technician_id
      left join documents d on d.id = j.sale_document_id
     where ${scopeSql(session)} ${search} ${filters} and ${tabSql(tab)}
     order by ${tab === "delivered" || tab === "cancelled" ? sql`j.updated_at desc nulls last, j.id desc` : tab === "overdue" || tab === "ready" ? sql`j.promised_at nulls last, j.id` : sql`j.id desc`}
     limit ${size} offset ${(page - 1) * size}`);
  const total = Number(counts?.[tab] ?? 0);
  const claims = await claimCounts(db, session.business!.id, session.business!.timeZone, rows.filter((r) => r.status === "delivered").map((r) => r.id));
  return { tab, rows: rows.map((r) => ({ ...r, claims: claims.get(r.id)?.count ?? 0 })), counts: counts ?? { all: 0, open: 0, waiting_parts: 0, ready: 0, overdue: 0, delivered: 0, cancelled: 0, follow_up: 0 }, page, pages: Math.max(1, Math.ceil(total / size)) };
}

/** A customer's repair jobs, newest first (the contact page's small list). */
export async function contactJobs(session: Session, contactId: number, limit = 10) {
  const db = await getDb();
  const rows = await db.execute<{ id: number; jobNo: string; status: RepairStatus; brand: string | null; model: string | null; createdAt: string; total: string; due: string }>(sql`
    select j.id::int as id, j.job_no as "jobNo", j.status, j.brand, j.model, j.created_at::text as "createdAt", coalesce(d.grand_total, 0)::text as total, ${DUE_SQL}::text as due
      from repair_jobs j left join documents d on d.id = j.sale_document_id
     where ${scopeSql(session)} and j.contact_id = ${contactId} and not j.is_internal
     order by j.id desc limit ${limit + 1}`);
  const [k] = await db.execute<{ n: number; open: number }>(sql`select count(*)::int as n, count(*) filter (where j.status in ${OPEN_SQL})::int as open from repair_jobs j where ${scopeSql(session)} and j.contact_id = ${contactId} and not j.is_internal`);
  return { rows: [...rows].slice(0, limit), count: k?.n ?? 0, open: k?.open ?? 0 };
}

/** One job with its bill, money and timeline — or null when it is not this user's to see. The lock secret never leaves. */
export async function getJob(session: Session, id: number) {
  const db = await getDb(); const bid = session.business!.id;
  const [job] = await db.select().from(s.repairJobs).where(and(eq(s.repairJobs.id, id), eq(s.repairJobs.businessId, bid), isNull(s.repairJobs.deletedAt)));
  if (!job || !canSeeJob(session, job)) return null;
  const { lockSecret, ...safe } = job;
  const [contact] = await db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, altMobile: s.contacts.alternateNumber, businessName: s.contacts.businessName }).from(s.contacts).where(eq(s.contacts.id, job.contactId));
  const [addr] = await db.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, job.contactId)).orderBy(desc(s.contactAddresses.isDefaultBilling), s.contactAddresses.id).limit(1);
  const address = (addr ? [addr.line1, addr.line2, addr.landmark, [addr.city, addr.state].filter(Boolean).join(", "), addr.zipCode] : []).filter(Boolean).join(", ") || null;
  const [loc] = await db.select({ name: s.locations.name }).from(s.locations).where(eq(s.locations.id, job.locationId));
  const users = await db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName }).from(s.users).where(and(eq(s.users.businessId, bid), eq(s.users.isActive, true))).orderBy(s.users.firstName);
  const userName = (uid: number | null) => { const u = users.find((x) => x.id === uid); return u ? `${u.first} ${u.last ?? ""}`.trim() : null; };
  const [serial] = job.serialId ? await db.select({ id: s.productSerials.id, number: s.productSerials.serialNumber, status: s.productSerials.status, warrantyUntil: s.productSerials.warrantyUntil, productName: s.products.name, soldAt: s.productSerials.soldAt })
    .from(s.productSerials).innerJoin(s.products, eq(s.products.id, s.productSerials.productId)).where(eq(s.productSerials.id, job.serialId)) : [];
  const [product] = job.productId ? await db.select({ name: s.products.name }).from(s.products).where(eq(s.products.id, job.productId)) : [];
  const [doc] = job.saleDocumentId ? await db.select({ id: s.documents.id, docNo: s.documents.docNo, status: s.documents.status, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, publicId: s.documents.publicId, subtotal: s.documents.subtotal, discountAmount: s.documents.discountAmount }).from(s.documents).where(eq(s.documents.id, job.saleDocumentId)) : [];
  const showCost = can(session, "repair.view_part_cost");
  const svc = doc ? (await db.select({ id: s.variations.id }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).where(and(eq(s.products.businessId, bid), eq(s.products.sku, `SVC-REPAIR-${bid}`))).limit(1))[0] : undefined;
  const costs = doc ? await lineCosts(db, doc.id) : new Map<number, string>();
  const wars = doc ? await lineWarranties(db, doc.id) : new Map<number, { days: number; until: string | null }>();
  const suppliers = doc && showCost ? await partSuppliers(db, bid, doc.id) : new Map<number, string>();
  const lines: BillLine[] = doc ? (await billRows(db, doc.id)).map((r) => {
    const oc = costs.get(r.l.id); const inp = asInput(r);
    const kind: BillLine["kind"] = oc != null ? "outside" : (r.manageStock || r.stockFrom != null) && r.l.variationId !== svc?.id ? "part" : "labour";
    return {
      lineId: r.l.id, lineNo: r.l.lineNo, variationId: r.l.variationId, productId: r.l.productId, name: r.l.description || (r.variationName && r.variationName !== "DEFAULT" ? `${r.productName} - ${r.variationName}` : r.productName),
      description: r.l.description, kind, quantity: r.l.quantity, unitPrice: r.l.unitPriceInc, lineTotal: r.l.lineTotal, serials: r.l.serialNumbers ?? [],
      // cost only with repair.view_part_cost — a stock part's purchase price, or what an outside part cost
      unitCost: !showCost ? null : kind === "outside" ? oc! : kind === "part" ? r.cost : null,
      priceBefore: new Decimal(inp.unitPrice).toFixed(4), discountType: inp.discountType ?? null, discountValue: new Decimal(inp.discountValue || 0).toFixed(4),
      warrantyDays: wars.get(r.l.id)?.days ?? null, warrantyUntil: wars.get(r.l.id)?.until ?? null, supplier: suppliers.get(r.l.id) ?? null,
    };
  }) : [];
  const adv = await jobAdvance(db, bid, job.id);
  const back = await refundable(db, job, doc ? { id: doc.id, status: doc.status } : null);
  const gross = lines.reduce((a, l) => a.plus(new Decimal(l.priceBefore).mul(l.quantity)), new Decimal(0));
  const subtotal = new Decimal(doc?.subtotal ?? 0);
  const total = new Decimal(doc?.grandTotal ?? 0);
  const final = doc?.status === "final";
  const paid = new Decimal(final ? doc!.paidTotal : 0);
  const due = final ? Decimal.max(total.minus(paid), 0) : Decimal.max(total.minus(adv.left), 0);
  const events = await db.select({ id: s.repairStatusEvents.id, from: s.repairStatusEvents.fromStatus, to: s.repairStatusEvents.toStatus, note: s.repairStatusEvents.note, userId: s.repairStatusEvents.userId, at: s.repairStatusEvents.at })
    .from(s.repairStatusEvents).where(and(eq(s.repairStatusEvents.jobId, job.id), eq(s.repairStatusEvents.businessId, bid))).orderBy(desc(s.repairStatusEvents.at), desc(s.repairStatusEvents.id));
  // every payment on the job: its advances, money taken on the final bill (also a batch-mate's advance used on it), refunds
  const pays = [...await db.execute<{ id: number; kind: "advance" | "payment" | "refund"; amount: string; at: string; method: string; note: string | null; reference_no: string | null; user_id: number | null }>(sql`
    select x.id::int as id, x.kind, x.amount::text as amount, to_json(x.at)#>>'{}' as at, pm.name as method, x.note, x.reference_no, x.user_id::int as user_id from (
      select p.id, case when p.is_refund then 'refund' else 'advance' end as kind, p.amount, p.paid_at as at, p.payment_method_id, p.note, p.reference_no, p.created_by as user_id
        from payments p where p.business_id = ${bid} and p.ref_type = 'repair_job' and p.ref_id = ${job.id} and p.deleted_at is null
      union all
      select p.id, 'payment', a.amount, p.paid_at, p.payment_method_id, p.note, p.reference_no, p.created_by
        from payment_allocations a join payments p on p.id = a.payment_id
       where ${final ? sql`a.document_id = ${doc!.id}` : sql`false`} and p.business_id = ${bid} and p.deleted_at is null and not (coalesce(p.ref_type, '') = 'repair_job' and p.ref_id = ${job.id})
      union all
      select p.id, 'refund', a.amount, p.paid_at, p.payment_method_id, p.note, p.reference_no, p.created_by
        from payment_allocations a join payments p on p.id = a.payment_id join documents rt on rt.id = a.document_id
       where ${final ? sql`rt.parent_id = ${doc!.id}` : sql`false`} and rt.type = 'sale_return' and rt.status = 'final' and p.business_id = ${bid} and p.deleted_at is null and p.is_refund
         and not (coalesce(p.ref_type, '') = 'repair_job' and p.ref_id = ${job.id})
    ) x join payment_methods pm on pm.id = x.payment_method_id order by x.at desc, x.id desc`)];
  const linked = await db.select({ id: s.repairJobs.id, jobNo: s.repairJobs.jobNo, status: s.repairJobs.status, reopenedFrom: s.repairJobs.reopenedFromJobId, batchNo: s.repairJobs.batchNo, brand: s.repairJobs.brand, model: s.repairJobs.model }).from(s.repairJobs)
    .where(and(eq(s.repairJobs.businessId, bid), isNull(s.repairJobs.deletedAt), sql`(${s.repairJobs.reopenedFromJobId} = ${job.id} or ${s.repairJobs.id} = ${job.reopenedFromJobId ?? 0} ${job.batchNo ? sql`or ${s.repairJobs.batchNo} = ${job.batchNo}` : sql``})`, sql`${s.repairJobs.id} <> ${job.id}`));
  return {
    job: { ...safe, hasLock: job.lockType !== "none" && !!lockSecret },
    customer: contact ? { ...contact, address } : null, locationName: loc?.name ?? "", technicianName: userName(job.technicianId), createdByName: userName(job.createdBy), deliveredByName: userName(job.deliveredBy),
    agentName: userName(job.commissionAgentId), qcNames: { by: userName(job.qc?.by ?? null), signedBy: userName(job.qc?.signedBy ?? null) },
    serial: serial ?? null, productName: product?.name ?? serial?.productName ?? null,
    bill: doc ? { id: doc.id, docNo: doc.docNo, status: doc.status, publicId: doc.publicId } : null,
    lines,
    money: { estimate: job.estimate, total: total.toFixed(2), advanceTaken: new Decimal(adv.taken).toFixed(2), advanceLeft: Decimal.max(new Decimal(adv.left), 0).toFixed(2), paid: paid.toFixed(2), due: due.toFixed(2),
      /** before any discount · line discounts · the job (bill) discount */
      gross: gross.toFixed(2), lineDiscount: Decimal.max(gross.minus(subtotal), 0).toFixed(2), discount: new Decimal(doc?.discountAmount ?? 0).toFixed(2),
      /** money received on the job, what was given back, and what may still go back (refundJob) */
      received: back.received.toFixed(2), refunded: back.refunded.toFixed(2), refundable: back.refundable.toFixed(2) },
    payments: pays.map((p) => ({ id: p.id, kind: p.kind, amount: new Decimal(p.amount).toFixed(2), at: new Date(p.at).toISOString(), method: p.method, note: p.note, referenceNo: p.reference_no, user: userName(p.user_id) })),
    /** the customer's loyalty points and what this job gives (null = module off, or may not see points) */
    loyalty: await repairLoyalty(db, session, job),
    batchMoney: job.batchNo ? await batchMoney(db, session, job) : null,
    timeline: [
      ...events.map((e) => ({ kind: "event" as const, id: `e${e.id}`, at: e.at.toISOString(), from: e.from, to: e.to, note: e.note, user: userName(e.userId) })),
      ...pays.filter((p) => p.kind === "advance").map((p) => ({ kind: "payment" as const, id: `p${p.id}`, at: new Date(p.at).toISOString(), from: null, to: null, note: `Advance ${new Decimal(p.amount).toFixed(2)} · ${p.method}`, user: null })),
    ].sort((a, b) => b.at.localeCompare(a.at)),
    reopenedFrom: linked.find((l) => l.id === job.reopenedFromJobId) ?? null,
    cameBackAs: linked.filter((l) => l.reopenedFrom === job.id),
    /** every time a warranty was claimed on this item's jobs, newest first */
    claims: await jobClaims(db, bid, session.business!.timeZone, job.id),
    batch: job.batchNo ? linked.filter((l) => l.batchNo === job.batchNo) : [],
    /** parts fitted on earlier jobs of this item, to take back: on a warranty job, or a delivered job whose warranty was claimed */
    oldParts: !job.isInternal && (job.isWarranty || job.status === "delivered") ? await oldParts(db, bid, job.id) : [],
    next: REPAIR_TRANSITIONS[job.status].filter((x) => isOpenStatus(x)),
    technicians: users.map((u) => ({ id: u.id, name: `${u.first} ${u.last ?? ""}`.trim() })),
  };
}
export type RepairJobView = NonNullable<Awaited<ReturnType<typeof getJob>>>;

/** Active users of the business (technician pickers). */
export async function repairUsers(session: Session) {
  const db = await getDb();
  const rows = await db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName }).from(s.users).where(and(eq(s.users.businessId, session.business!.id), eq(s.users.isActive, true))).orderBy(s.users.firstName);
  return rows.map((u) => ({ id: u.id, name: `${u.first} ${u.last ?? ""}`.trim() }));
}

/** What a product costs in a price group (Products › Price groups); no price there = the selling price. */
const groupPriceSql = (groupId: number) => sql<string>`coalesce((select case when vp.price_type = 'percentage' then round(${s.variations.sellPriceInc} * (100 - vp.value) / 100, 2) else vp.value end
  from variation_prices vp where vp.variation_id = ${s.variations.id} and vp.price_group_id = ${groupId} limit 1), ${s.variations.sellPriceInc})::text`;

/** Parts / labour search for the job page: the customer's price, stock at the job's location; cost only with repair.view_part_cost. */
export async function searchParts(session: Session, q: string, locationId: number, contactId: number | null = null) {
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`;
  const group = contactId ? await customerPriceGroup(db as never, bid, contactId, locationId) : null;
  const rows = await db.select({
    variationId: s.variations.id, name: s.products.name, variation: s.variations.name, sku: s.variations.sku, price: group ? groupPriceSql(group.id) : s.variations.sellPriceInc, cost: s.variations.purchasePriceInc,
    manageStock: s.products.manageStock, serialised: s.products.enableSerialNumbers,
    stock: sql<string>`coalesce((select qty_on_hand from stock_levels sl where sl.variation_id = ${s.variations.id} and sl.location_id = ${locationId}), 0)::text`,
  }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
    .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true), sql`${s.products.sku} <> ${`SVC-REPAIR-${bid}`}`,
      q.trim() ? sql`(${s.products.name} ilike ${term} or ${s.variations.sku} ilike ${term} or ${s.variations.barcode} = ${q.trim()} or (${s.variations.name} <> 'DEFAULT' and ${s.variations.name} ilike ${term}))` : undefined))
    .orderBy(s.products.name, s.variations.id).limit(15);
  const cost = can(session, "repair.view_part_cost");
  return rows.map((r) => ({ ...r, name: r.variation && r.variation !== "DEFAULT" ? `${r.name} - ${r.variation}` : r.name, cost: cost ? r.cost : null }));
}

/** What this customer brought in before, one line per item (newest first): New job offers them again. */
export async function customerItems(session: Session, contactId: number) {
  const bid = session.business!.id;
  const rows = await (await getDb()).select({ id: s.repairJobs.id, deviceType: s.repairJobs.deviceType, imei: s.repairJobs.imei, imei2: s.repairJobs.imei2, brand: s.repairJobs.brand, model: s.repairJobs.model, colour: s.repairJobs.colour, itemDetails: s.repairJobs.itemDetails,
    isInternal: s.repairJobs.isInternal, locationId: s.repairJobs.locationId, technicianId: s.repairJobs.technicianId, createdBy: s.repairJobs.createdBy })
    .from(s.repairJobs).where(and(eq(s.repairJobs.businessId, bid), eq(s.repairJobs.contactId, contactId), eq(s.repairJobs.isInternal, false), isNull(s.repairJobs.deletedAt))).orderBy(desc(s.repairJobs.id)).limit(60);
  const seen = new Set<string>(); const out = [];
  for (const r of rows) {
    const key = r.imei ?? `${r.deviceType}|${r.brand ?? ""}|${r.model ?? ""}|${r.colour ?? ""}`.toLowerCase();
    if ((!r.imei && !r.brand && !r.model) || seen.has(key) || !canSeeJob(session, r)) continue;
    seen.add(key);
    out.push({ id: r.id, deviceType: r.deviceType, imei: r.imei ?? "", imei2: r.imei2 ?? "", brand: r.brand ?? "", model: r.model ?? "", colour: r.colour ?? "", itemDetails: r.itemDetails ?? {} });
    if (out.length >= 8) break;
  }
  return out;
}

/** Whether an IMEI is one we sold (New job fills the product and shows the warranty badge), plus its recent jobs. */
export async function imeiInfo(session: Session, imei: string) {
  const n = normaliseSerial(imei);
  if (n.length < 4) return null;
  const db = await getDb(); const bid = session.business!.id;
  const [ser] = await db.select({ id: s.productSerials.id, status: s.productSerials.status, warrantyUntil: s.productSerials.warrantyUntil, productId: s.productSerials.productId, productName: s.products.name, soldAt: s.productSerials.soldAt })
    .from(s.productSerials).innerJoin(s.products, eq(s.products.id, s.productSerials.productId))
    .where(and(eq(s.productSerials.businessId, bid), sql`(${s.productSerials.serialNumber} = ${n} or ${s.productSerials.serial2} = ${n})`)).limit(1);
  const jobs = (await db.select({ id: s.repairJobs.id, jobNo: s.repairJobs.jobNo, status: s.repairJobs.status, warrantyUntil: s.repairJobs.warrantyUntil, deliveredAt: s.repairJobs.deliveredAt, problems: s.repairJobs.problems, brand: s.repairJobs.brand, model: s.repairJobs.model, colour: s.repairJobs.colour, deviceType: s.repairJobs.deviceType, itemDetails: s.repairJobs.itemDetails, imei2: s.repairJobs.imei2,
    lockType: s.repairJobs.lockType, isInternal: s.repairJobs.isInternal, locationId: s.repairJobs.locationId, technicianId: s.repairJobs.technicianId, createdBy: s.repairJobs.createdBy })
    .from(s.repairJobs).where(and(eq(s.repairJobs.businessId, bid), isNull(s.repairJobs.deletedAt), sql`(${s.repairJobs.imei} = ${n} or ${s.repairJobs.imei2} = ${n})`)).orderBy(desc(s.repairJobs.id)).limit(5))
    .filter((j) => canSeeJob(session, j)).map(({ locationId: _l, technicianId: _t, createdBy: _c, ...j }) => ({ ...j, closed: !isOpenStatus(j.status) && !j.isInternal, hasLock: j.lockType !== "none" }));
  const td = today(session);
  const wc = await warrantyCase(db, bid, td, { imei: n });
  const claims = await claimCounts(db, bid, session.business!.timeZone, jobs.map((j) => j.id));
  return {
    /** the one warranty check: which case applies (repair of ours / phone we sold / neither) and its line for the screen */
    warranty: wc, warrantyText: warrantyCaseText(wc),
    sold: ser && ser.status === "sold" ? { productId: ser.productId, productName: ser.productName, soldAt: ser.soldAt?.toISOString() ?? null, warrantyUntil: ser.warrantyUntil, inWarranty: !!ser.warrantyUntil && ser.warrantyUntil >= td } : null,
    jobs: jobs.map((j) => ({ ...j, deliveredAt: j.deliveredAt?.toISOString() ?? null, inWarranty: !!j.warrantyUntil && j.warrantyUntil >= td, claims: claims.get(j.id) ?? null })),
  };
}

// ───────────────────────────── public tracking (/t/[token]) ─────────────────────────────
export const TRACK_TOKEN_RE = /^\d+-[A-Za-z0-9_-]{22}$/;
export type TrackView = { jobNo: string; device: string; status: RepairStatus; promisedAt: string | null; readyAt: string | null; deliveredAt: string | null; createdAt: string; warrantyUntil: string | null;
  total: string; paid: string; due: string; estimate: string | null; statusLabel: string; discount: string; gross: string; businessId: number; locationId: number; businessName: string; currencySymbol: string; timeZone: string; countryId: number | null;
  /** the warranty card after delivery: what the warranty covers, the parts with their own warranty, the shop's after-repair terms */
  warrantyCover: string | null; partWarranties: Array<{ name: string; until: string }>; afterTerms: string; isResolved: boolean | null;
  /** the shop's day now (for "N days left") */
  today: string;
  /** for the customer's videos (docs/30 §4) */
  jobId: number; modules: Record<string, unknown> | null;
  /** the customer's other items handed in together, each with its own link */
  batch: Array<{ jobNo: string; device: string; statusLabel: string; token: string }>;
  /** "How was it?" — the feedback link while it isn't answered */
  feedbackToken: string | null };

/**
 * What the customer's tracking link shows. Selected column by column on purpose: never the lock, notes, costs, the
 * technician or other jobs. Null for an unknown / malformed token.
 */
export async function trackJobTx(db: Tx, token: string): Promise<TrackView | null> {
  if (!TRACK_TOKEN_RE.test(token)) return null;
  const [r] = await db.execute<{ id: number; business_id: number; location_id: number; job_no: string; brand: string | null; model: string | null; colour: string | null; status: RepairStatus; promised_at: string | null; ready_at: string | null; delivered_at: string | null;
    created_at: string; warranty_until: string | null; warranty_note: string | null; is_resolved: boolean | null; estimate: string | null; total: string | null; discount: string | null; line_discount: string | null; paid: string | null; doc_status: string | null; business_name: string; currency_symbol: string | null; time_zone: string | null; country_id: number | null; adv_left: string; settings: Record<string, unknown> | null; mods: Record<string, unknown> | null }>(sql`
    select j.id::int as id, j.business_id::int as business_id, j.location_id::int as location_id, j.job_no, j.brand, j.model, j.colour, j.status,
           j.promised_at::text as promised_at, j.ready_at::text as ready_at, j.delivered_at::text as delivered_at, j.created_at::text as created_at, j.warranty_until::text as warranty_until, j.warranty_note, j.is_resolved, j.estimate::text as estimate,
           d.grand_total::text as total, d.discount_amount::text as discount,
           (select sum(dl.quantity * dl.unit_price_before_discount) - sum(dl.line_total) from document_lines dl where dl.document_id = d.id)::text as line_discount, -- repair lines are always entered inc tax
           d.paid_total::text as paid, d.status as doc_status, b.name as business_name, b.currency_symbol, b.time_zone, b.country_id::int as country_id, b.settings, b.enabled_modules as mods, (${ADV_LEFT})::text as adv_left
      from repair_jobs j join businesses b on b.id = j.business_id
      left join documents d on d.id = j.sale_document_id
     where j.public_token = ${token} and j.deleted_at is null and not j.is_internal`);
  if (!r) return null;
  const total = new Decimal(r.total ?? 0);
  const final = r.doc_status === "final";
  const paid = final ? new Decimal(r.paid ?? 0) : Decimal.min(Decimal.max(new Decimal(r.adv_left), 0), total);
  const rs = repairSettings(r.settings);
  // same batch and the same customer only; the link already shows this customer's job, so it may lead to the others
  const mates = await db.execute<{ job_no: string; brand: string | null; model: string | null; status: RepairStatus; token: string }>(sql`
    select m.job_no, m.brand, m.model, m.status, m.public_token as token from repair_jobs j join repair_jobs m on m.business_id = j.business_id and m.batch_no = j.batch_no and m.contact_id = j.contact_id and m.id <> j.id
     where j.id = ${r.id} and j.business_id = ${r.business_id} and j.batch_no is not null and m.deleted_at is null and not m.is_internal and m.public_token is not null order by m.id limit ${BATCH_MAX}`);
  const [fb] = r.status === "delivered" && r.mods?.feedback ? await db.execute<{ token: string }>(sql`
    select token from feedback where business_id = ${r.business_id} and source = 'repair' and source_id = ${r.id} and submitted_at is null limit 1`) : [];
  // part warranties only once delivered (their last day is set at delivery); names only — never costs or serials
  const parts = r.status === "delivered" ? await db.execute<{ name: string; until: string }>(sql`
    select coalesce(dl.description, p.name) as name, w.warranty_until::text as until
      from repair_line_warranties w join document_lines dl on dl.id = w.document_line_id join products p on p.id = dl.product_id
     where w.business_id = ${r.business_id} and w.job_id = ${r.id} and w.warranty_until is not null order by dl.line_no`) : [];
  return {
    warrantyCover: r.status === "delivered" ? r.warranty_note : null, partWarranties: [...parts], afterTerms: rs.afterTerms, isResolved: r.is_resolved,
    today: localDay(new Date(), r.time_zone ?? "Asia/Kolkata"),
    jobNo: r.job_no, device: [r.brand, r.model, r.colour].filter(Boolean).join(" · ") || "Item", status: r.status, promisedAt: r.promised_at, readyAt: r.ready_at, deliveredAt: r.delivered_at, createdAt: r.created_at, warrantyUntil: r.warranty_until,
    total: total.toFixed(2), paid: paid.toFixed(2), due: Decimal.max(total.minus(paid), 0).toFixed(2),
    discount: Decimal.max(new Decimal(r.discount ?? 0).plus(Decimal.max(new Decimal(r.line_discount ?? 0), 0)), 0).toFixed(2),
    gross: total.plus(Decimal.max(new Decimal(r.discount ?? 0).plus(Decimal.max(new Decimal(r.line_discount ?? 0), 0)), 0)).toFixed(2),
    estimate: r.estimate != null ? new Decimal(r.estimate).toFixed(2) : null,
    statusLabel: statusLabels(repairSettings(r.settings))[r.status] ?? r.status,
    jobId: Number(r.id), modules: r.mods, feedbackToken: fb?.token ?? null,
    batch: mates.map((m) => ({ jobNo: m.job_no, device: [m.brand, m.model].filter(Boolean).join(" ") || "Item", statusLabel: statusLabels(rs)[m.status] ?? m.status, token: m.token })),
    businessId: Number(r.business_id), locationId: Number(r.location_id), businessName: r.business_name, currencySymbol: r.currency_symbol ?? "₹", timeZone: r.time_zone ?? "Asia/Kolkata", countryId: r.country_id ?? null,
  };
}
export async function trackJob(token: string) { return trackJobTx(await getDb(), token); }

/**
 * Public lookup (`/t`): the job number AND the last 4 digits of the customer's mobile give that one job's tracking
 * token — nothing else. Never by mobile alone and never a list (docs/25 D8: that leaked other shops' customers). The
 * same null comes back for a wrong number, a wrong mobile, or a pair that fits more than one job, so a caller learns
 * nothing from a miss. `businessId` null = any business in this database (job numbers repeat across shops, so the 4
 * digits must then single one out).
 */
export async function findTrackToken(db: Tx, businessId: number | null, jobNo: string, last4: string): Promise<string | null> {
  const no = String(jobNo ?? "").trim().toUpperCase().slice(0, 40);
  const four = String(last4 ?? "").replace(/\D/g, "");
  // the query always runs, also for input that can't match, so a bad guess takes as long as a near miss
  const ok = no.length >= 3 && /^\d{4}$/.test(four);
  const rows = await db.execute<{ token: string }>(sql`
    select j.public_token as token from repair_jobs j join contacts c on c.id = j.contact_id
     where upper(j.job_no) = ${ok ? no : "-"} and j.deleted_at is null and not j.is_internal
       and right(regexp_replace(coalesce(c.mobile, ''), '\\D', '', 'g'), 4) = ${ok ? four : "----"}
       ${businessId != null ? sql`and j.business_id = ${businessId}` : sql``}
     limit 2`);
  return ok && rows.length === 1 ? rows[0]!.token : null;
}

/** One line for the sale bill made from a repair job: the job number and the repair warranty's last day. */
export async function repairBillNote(db: Tx, businessId: number, saleDocumentId: number): Promise<string | null> {
  const [j] = await db.select({ jobNo: s.repairJobs.jobNo, until: s.repairJobs.warrantyUntil, status: s.repairJobs.status }).from(s.repairJobs)
    .where(and(eq(s.repairJobs.businessId, businessId), eq(s.repairJobs.saleDocumentId, saleDocumentId), isNull(s.repairJobs.deletedAt))).limit(1);
  if (!j) return null;
  return j.status === "delivered" && j.until ? `Repair job ${j.jobNo} · Repair warranty till ${fmtDay(j.until)}` : `Repair job ${j.jobNo}`;
}
/** 2026-11-13 → 13 Nov 2026 (a calendar day, no time zone involved). */
export const fmtDay = (day: string) => { const [y, m, d] = day.split("-").map(Number) as [number, number, number]; return `${String(d).padStart(2, "0")} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`; };

/** What a job form needs for brand and model: Repairs › Repair prices' list, whether only it may be used, and who may add to it. */
export async function brandCatalog(session: Session) {
  return { only: repairSettings(session.business!.settings).brandModel === "list", canAdd: can(session, RP.add), brands: await repairBrandList((await getDb()) as never, session.business!.id) };
}
export type BrandCatalog = Awaited<ReturnType<typeof brandCatalog>>;

/** Brands and models typed on earlier jobs, most used first (the New job suggestions). */
export async function deviceSuggestions(session: Session) {
  const db = await getDb();
  const rows = await db.execute<{ brand: string | null; model: string | null }>(sql`
    select j.brand, j.model from repair_jobs j where ${scopeSqlAll(session)} and (j.brand is not null or j.model is not null)
     group by j.brand, j.model order by count(*) desc, max(j.id) desc limit 400`);
  const brands: string[] = []; const models: Array<{ brand: string; model: string }> = [];
  for (const r of rows) {
    if (r.brand && !brands.some((b) => b.toLowerCase() === r.brand!.toLowerCase())) brands.push(r.brand);
    if (r.model) models.push({ brand: r.brand ?? "", model: r.model });
  }
  return { brands: brands.slice(0, 60), models: models.slice(0, 300) };
}

/** Job ids → batch siblings for the job card (one card per batch). */
export async function batchJobIds(session: Session, job: { id: number; batchNo: string | null }) {
  if (!job.batchNo) return [job.id];
  const db = await getDb();
  const rows = await db.select({ id: s.repairJobs.id, locationId: s.repairJobs.locationId, technicianId: s.repairJobs.technicianId, createdBy: s.repairJobs.createdBy }).from(s.repairJobs)
    .where(and(eq(s.repairJobs.businessId, session.business!.id), eq(s.repairJobs.batchNo, job.batchNo), isNull(s.repairJobs.deletedAt))).orderBy(asc(s.repairJobs.id));
  return rows.filter((r) => canSeeJob(session, r)).map((r) => r.id);
}

/** Save Settings › Repair (merged into businesses.settings.repair). */
export async function saveRepairSettings(tx: Tx, session: Session, input: ReturnType<typeof repairSettings>) {
  // the time targets are set on Settings › Branch targets: this screen doesn't have them, so they stay as saved
  const [b] = await tx.execute<{ t: RepairSettings["timeTargets"] | null }>(sql`select settings #> '{repair,timeTargets}' as t from businesses where id = ${session.business!.id} for update`);
  const was = repairSettings(session.business!.settings).brandModel;
  if (input.brandModel === "list" && was !== "list" && !(await hasRepairModels(tx, session.business!.id))) throw new AppError("Add brands and models under Repairs › Repair prices first", "brandModel");
  // the messages have their own screen too (Settings › Message templates): what is saved there stays as it is
  const value: Partial<RepairSettings> = { ...input, timeTargets: repairSettings({ repair: { timeTargets: b?.t } }).timeTargets }; delete value.messages;
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{repair}', ${JSON.stringify(value)}::jsonb
    || case when settings #> '{repair,messages}' is null then '{}'::jsonb else jsonb_build_object('messages', settings #> '{repair,messages}') end), updated_at = now() where id = ${session.business!.id}`);
  await auditLog(tx, { businessId: session.business!.id, userId: session.user.id, entity: "business", entityId: session.business!.id, action: "repair_settings", changes: {} });
}


// ───────────────────────────── technician board ─────────────────────────────
export type BoardCard = { id: number; jobNo: string; status: RepairStatus; brand: string | null; model: string | null; colour: string | null; problems: string[]; promisedAt: string | null; createdAt: string;
  technicianId: number | null; technician: string | null; customer: string; isWarranty: boolean; isInternal: boolean; overdue: boolean; total: string;
  priority: "normal" | "urgent" | "express"; deviceType: string };

/** Open jobs for the board (one column per open status), oldest first; `tech` filters like the list. */
export async function boardJobs(session: Session, q: { tech?: string; locationId?: number | null } = {}) {
  const db = await getDb();
  const rows = await db.execute<BoardCard>(sql`
    select j.id::int as id, j.job_no as "jobNo", j.status, j.brand, j.model, j.colour, j.problems, to_json(j.promised_at)#>>'{}' as "promisedAt", to_json(j.created_at)#>>'{}' as "createdAt",
           j.technician_id::int as "technicianId", nullif(trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), '') as technician,
           c.display_name as customer, j.is_warranty as "isWarranty", j.is_internal as "isInternal",
           (j.status <> 'ready' and j.promised_at < now()) as overdue, coalesce(d.grand_total, 0)::text as total, j.priority, j.device_type as "deviceType"
      from repair_jobs j join contacts c on c.id = j.contact_id
      left join users u on u.id = j.technician_id
      left join documents d on d.id = j.sale_document_id
     where ${scopeSql(session)} and j.status in ${OPEN_SQL} ${techSql(session, q.tech)} ${locSql(q.locationId)}
     order by case j.priority when 'express' then 0 when 'urgent' then 1 else 2 end, j.promised_at nulls last, j.id
     limit 500`);
  return [...rows];
}

// ───────────────────────────── dashboard widget ─────────────────────────────
/** "Jobs in shop / Ready / Overdue" plus today's in / out and the ready list with phone numbers (scoped like the list). */
export async function repairWidgetData(session: Session) {
  const db = await getDb();
  const day = shopDayOf(session.business), month = (c: SQL) => sql`date_trunc('month', ${day.clock(c)})`;
  const [k] = await db.execute<{ in_shop: number; ready: number; overdue: number; received_today: number; delivered_today: number; month_revenue: string }>(sql`
    select count(*) filter (where j.status in ${OPEN_SQL})::int as in_shop,
           count(*) filter (where j.status = 'ready')::int as ready,
           count(*) filter (where j.status in ${OPEN_SQL} and j.status <> 'ready' and j.promised_at < now())::int as overdue,
           count(*) filter (where ${day.of(sql`j.created_at`)} = ${day.today})::int as received_today,
           count(*) filter (where j.status = 'delivered' and ${day.of(sql`j.delivered_at`)} = ${day.today})::int as delivered_today,
           coalesce(sum(d.grand_total) filter (where j.status = 'delivered' and d.status = 'final' and ${month(sql`j.delivered_at`)} = ${month(sql`now()`)}), 0)::text as month_revenue
      from repair_jobs j left join documents d on d.id = j.sale_document_id
     where ${scopeSql(session)} and not j.is_internal`);
  const ready = await db.execute<{ id: number; jobNo: string; customer: string; mobile: string | null; brand: string | null; model: string | null; readyAt: string | null }>(sql`
    select j.id::int as id, j.job_no as "jobNo", c.display_name as customer, c.mobile, j.brand, j.model, j.ready_at::text as "readyAt"
      from repair_jobs j join contacts c on c.id = j.contact_id
     where ${scopeSql(session)} and j.status = 'ready' and not j.is_internal
     order by j.ready_at nulls last, j.id limit 6`);
  return {
    inShop: k?.in_shop ?? 0, ready: k?.ready ?? 0, overdue: k?.overdue ?? 0, receivedToday: k?.received_today ?? 0, deliveredToday: k?.delivered_today ?? 0,
    monthRevenue: new Decimal(k?.month_revenue ?? 0).toFixed(2), readyList: [...ready],
  };
}

// ───────────────────────────── customer approval on the tracking link ─────────────────────────────
/**
 * The customer approves the higher bill from `/t/[token]`. Safe because: the token is the only key (22 random
 * characters), the job must be waiting for approval, and the amount the customer saw must still be the bill total
 * (staff adding a line meanwhile makes the page reload instead of approving an amount nobody showed them).
 */
export async function approveByToken(tx: Tx, token: string, seenTotal: string) {
  if (!TRACK_TOKEN_RE.test(token)) throw new AppError("This link is not valid");
  const [job] = await tx.select().from(s.repairJobs).where(and(eq(s.repairJobs.publicToken, token), isNull(s.repairJobs.deletedAt), eq(s.repairJobs.isInternal, false))).for("update");
  if (!job) throw new AppError("This link is not valid");
  if (job.status !== "waiting_approval") throw new AppError("Nothing to approve now — the shop has already moved on", undefined, "CONFLICT");
  const [d] = job.saleDocumentId ? await tx.select({ total: s.documents.grandTotal }).from(s.documents).where(and(eq(s.documents.id, job.saleDocumentId), eq(s.documents.businessId, job.businessId))) : [];
  const total = new Decimal(d?.total ?? job.estimate ?? 0);
  if (!new Decimal(seenTotal || 0).minus(total).abs().lte(0.005)) throw new AppError("The amount changed — reload the page to see the new amount", undefined, "CONFLICT");
  const [ev] = await tx.select({ from: s.repairStatusEvents.fromStatus }).from(s.repairStatusEvents)
    .where(and(eq(s.repairStatusEvents.jobId, job.id), eq(s.repairStatusEvents.toStatus, "waiting_approval"), sql`${s.repairStatusEvents.fromStatus} <> 'waiting_approval'`)).orderBy(desc(s.repairStatusEvents.id)).limit(1);
  const back: RepairStatus = ev?.from && isOpenStatus(ev.from) && ev.from !== "waiting_approval" ? ev.from as RepairStatus : "in_progress";
  await tx.update(s.repairJobs).set({ approvedAt: new Date(), approvedBy: null, estimate: total.toFixed(4), status: back, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await tx.insert(s.repairStatusEvents).values({ businessId: job.businessId, jobId: job.id, fromStatus: job.status, toStatus: back, note: `Customer approved ${total.toFixed(2)} on the tracking link`, userId: null });
  await auditLog(tx, { businessId: job.businessId, userId: null, entity: "repair_job", entityId: job.id, action: "customer_approved", changes: { amount: total.toFixed(2), via: "tracking_link" } });
  return { status: back, total: total.toFixed(2) };
}

/** For services/repair-extras.ts (time log, parts to order, pickup & drop): the same lock / open check / timeline. */
export { loadJob as lockJob, assertOpen as assertJobOpen, logEvent as logJobEvent };
