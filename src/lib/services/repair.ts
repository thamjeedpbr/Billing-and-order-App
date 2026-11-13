import "server-only";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { RepairStatus } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { normaliseSerial } from "@/lib/serials";
import { atLocalDate, localDay } from "@/lib/dates";
import { seal, open } from "@/lib/db/secret-box";
import { issueStock, addCostToLayer, stockTargetsFor, type Tx } from "./stock";
import { saveSaleTx, saleSchema, paymentSchema, cancelSaleTx, type SaleInput } from "./sale-post";
import { storedPriceMode } from "./documents";
import { nextNumber } from "./numbering";
import { newPublicToken, serviceProduct, ownShopContact, takeMoney, advancesFor } from "./shop-common";
import { repairSettings, statusLabels, isOpenStatus, REPAIR_OPEN, LOCK_TYPES } from "./repair-settings";
import { waRepairStatus } from "./whatsapp";
import { syncDocumentCommissions } from "./commissions";
import { hasSignature } from "./attachments";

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

export const deviceSchema = z.object({
  imei: optText(40), imei2: optText(40), brand: optText(80), model: optText(120), colour: optText(40),
  productId: optInt.default(null),
  problems: chips, description: optText(2000), accessoriesIn: chips, risks: chips,
  condition: z.record(z.string(), z.boolean().nullable()).default({}),
  lockType: lockTypeSchema, lockSecret: optText(200),
  estimate: optNum.default(null),
  notes: optText(2000),
});
export type DeviceInput = z.infer<typeof deviceSchema>;

export const moneyLinesSchema = z.array(paymentSchema).max(10).default([]);

export const createJobsSchema = z.object({
  contactId: z.coerce.number({ message: "Pick the customer" }).int(),
  locationId: optInt.default(null),
  technicianId: optInt.default(null),
  promisedAt: optText(40),
  devices: z.array(deviceSchema).min(1, "Add a device").max(20),
  advance: moneyLinesSchema,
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
  notes: maybeText(2000),
  promisedAt: maybeText(40),
  /** change the customer (only before any advance or final bill) */
  contactId: z.coerce.number().int().optional(),
  technicianId: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().nullable()).optional(),
  /** true = keep the saved lock secret when `lockSecret` is blank */
  keepLock: z.boolean().default(true),
});

export const lineInSchema = z.object({
  jobId: z.coerce.number().int(),
  kind: z.enum(["part", "labour"]),
  variationId: optInt.default(null),
  description: optText(200),
  quantity: z.coerce.number().positive("Qty must be more than 0").default(1),
  unitPrice: optNum.default(null),
  serial: optText(60),
});
export const setLineSchema = z.object({ jobId: z.coerce.number().int(), lineId: z.coerce.number().int(), quantity: z.coerce.number().positive("Qty must be more than 0"), unitPrice: optNum.default(null) });
export const removeLineSchema = z.object({ jobId: z.coerce.number().int(), lineId: z.coerce.number().int(), reason: optText(300) });
export const deliverSchema = z.object({ jobId: z.coerce.number().int(), payments: moneyLinesSchema, warrantyDays: optInt.default(null) });
export const cancelSchema = z.object({
  jobId: z.coerce.number().int(),
  as: z.enum(["cancelled", "returned_unrepaired"]).default("cancelled"),
  reason: z.string().trim().min(2, "Say why").max(500),
  inspectionCharge: optNum.default(null),
  payments: moneyLinesSchema,
});
export const reopenSchema = z.object({
  jobId: z.coerce.number().int(),
  problems: maybeChips, description: maybeText(2000), promisedAt: maybeText(40),
  technicianId: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().nullable()).optional(),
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
  if (!isOpenStatus(job.status)) throw new AppError("This job is closed — it can't be changed. Use a sales return on its bill for corrections.", undefined, "CONFLICT");
}

async function logEvent(tx: Tx, session: Session, job: Pick<Job, "id" | "status">, to: RepairStatus | null, note: string | null) {
  await tx.insert(s.repairStatusEvents).values({ businessId: session.business!.id, jobId: job.id, fromStatus: job.status, toStatus: to ?? job.status, note, userId: session.user.id });
  if (to && to !== job.status) await waRepairStatus(tx, session.business!, job.id, to); // WhatsApp auto-message (off by default)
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
export type BillLine = { lineId: number; lineNo: number; variationId: number; productId: number; name: string; description: string | null; kind: "part" | "labour"; quantity: string; unitPrice: string; lineTotal: string; serials: string[]; unitCost: string | null };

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

async function currentLines(tx: Tx, job: Job) {
  if (!job.saleDocumentId) return [] as Array<{ lineId: number; input: LineIn; name: string; manageStock: boolean; lineTotal: string }>;
  const [doc] = await tx.select({ status: s.documents.status }).from(s.documents).where(and(eq(s.documents.id, job.saleDocumentId), eq(s.documents.businessId, job.businessId))).for("update");
  if (!doc || doc.status !== "draft") throw new AppError("This job's bill is already final", undefined, "CONFLICT");
  return (await billRows(tx, job.saleDocumentId)).map((r) => ({ lineId: r.l.id, input: asInput(r), name: r.l.description || r.productName, manageStock: r.manageStock || r.stockFrom != null, lineTotal: r.l.lineTotal }));
}

/** Re-save the draft with these lines (creates it on the first line, removes it when the last line goes). */
async function saveDraft(tx: Tx, session: Session, job: Job, lines: LineIn[]): Promise<{ id: number | null; total: string }> {
  if (!lines.length) {
    if (job.saleDocumentId) {
      await tx.update(s.repairJobs).set({ saleDocumentId: null, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
      await tx.delete(s.documents).where(and(eq(s.documents.id, job.saleDocumentId), eq(s.documents.status, "draft"), eq(s.documents.businessId, job.businessId)));
      job.saleDocumentId = null;
    }
    return { id: null, total: "0" };
  }
  const input = saleSchema.parse({ id: job.saleDocumentId, status: "draft", subType: "repair", contactId: job.contactId, locationId: job.locationId, notes: `Repair job ${job.jobNo}`, lines });
  const r = await saveSaleTx(tx, session, input);
  await stampSerials(tx, r.id, lines);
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
  for (const id of ids) left = left.plus((await advancesFor(tx, job.businessId, "repair_job", id)).left);
  return Decimal.max(left, 0);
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
  const [job] = await tx.insert(s.repairJobs).values({ ...v, businessId: bid, jobNo: no, publicToken: `${bid}-${newPublicToken()}`, createdBy: session.user.id }).returning();
  await tx.insert(s.repairStatusEvents).values({ businessId: bid, jobId: job!.id, fromStatus: null, toStatus: job!.status, note: null, userId: session.user.id });
  await waRepairStatus(tx, session.business!, job!.id, job!.status); // WhatsApp auto-message (off by default)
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
  const technicianId = input.technicianId ?? (can(session, "repair.view_assigned_only") ? session.user.id : null);
  if (input.technicianId != null && input.technicianId !== session.user.id && !can(session, "repair.assign_technician")) throw new AppError("You need permission: repair.assign_technician", "technicianId");
  await assertTechnician(tx, session, technicianId);
  const promisedAt = input.promisedAt ? atLocalDate(input.promisedAt, session.business!.timeZone) : null;
  const jobs: Job[] = [];
  let batchNo: string | null = null;
  for (const [i, d] of input.devices.entries()) {
    await assertProduct(tx, session, d.productId);
    const ours = await soldSerial(tx, bid, d.imei);
    const jobNo = await nextNumber(tx as never, { businessId: bid, locationId, docType: "repair", fyStartMonth: session.business!.fyStartMonth ?? 4 });
    if (i === 0 && input.devices.length > 1) batchNo = jobNo;
    const job = await insertJob(tx, session, {
      locationId, batchNo, contactId: input.contactId, isInternal: false,
      productId: d.productId ?? ours?.productId ?? null, serialId: ours?.id ?? null,
      imei: d.imei ? normaliseSerial(d.imei) : null, imei2: d.imei2 ? normaliseSerial(d.imei2) : null, brand: d.brand, model: d.model, colour: d.colour,
      problems: d.problems, description: d.description, accessoriesIn: d.accessoriesIn, risks: d.risks, condition: d.condition,
      lockType: d.lockSecret ? d.lockType : "none", lockSecret: await sealLock(d.lockType, d.lockSecret),
      estimate: money4(d.estimate), promisedAt, technicianId, notes: d.notes, status: "received",
    }, jobNo);
    jobs.push(job);
  }
  // the advance belongs to the first job (the batch's); Deliver applies it to any job of the batch
  const lines = input.advance.filter((p) => p.amount > 0);
  for (const p of lines) await takeMoney(tx, session, { ...p, referenceNo: p.referenceNo, contactId: input.contactId, locationId, purpose: "payment", refType: "repair_job", refId: jobs[0]!.id, note: `Advance for ${jobs[0]!.jobNo}` });
  for (const j of jobs) await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "repair_job", entityId: j.id, action: "created", changes: { jobNo: j.jobNo, batchNo } });
  return { ids: jobs.map((j) => j.id), jobNos: jobs.map((j) => j.jobNo), batchNo };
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
    problems: input.problems ?? [], description: input.description ?? null, technicianId: can(session, "repair.view_assigned_only") ? session.user.id : null, status: "received",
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
  notes: "staff note", imei: "IMEI", imei2: "IMEI 2", estimate: "estimate", promisedAt: "promised date", lockType: "lock", contactId: "customer", technicianId: "technician",
};
export async function updateJob(tx: Tx, session: Session, input: z.infer<typeof updateJobSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  await assertProduct(tx, session, input.productId);
  const set: Partial<typeof s.repairJobs.$inferInsert> = { updatedAt: new Date() };
  const keys = ["brand", "model", "colour", "productId", "problems", "description", "accessoriesIn", "risks", "condition", "notes"] as const;
  for (const k of keys) if (input[k] !== undefined) (set as Record<string, unknown>)[k] = input[k];
  if (input.imei !== undefined) set.imei = input.imei ? normaliseSerial(input.imei) : null;
  if (input.imei2 !== undefined) set.imei2 = input.imei2 ? normaliseSerial(input.imei2) : null;
  if (input.estimate !== undefined) set.estimate = money4(input.estimate);
  if (input.promisedAt !== undefined) set.promisedAt = input.promisedAt ? atLocalDate(input.promisedAt, session.business!.timeZone) : null;
  let recustomer = false;
  if (input.contactId !== undefined && input.contactId !== job.contactId) {
    if (job.isInternal) throw new AppError("An internal job stays on the shop", "contactId");
    await assertCustomer(tx, session, input.contactId);
    const adv = await advancesFor(tx, job.businessId, "repair_job", job.id);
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
  // only what really changed (the edit screen sends every field)
  const norm = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : JSON.stringify(v));
  const fields = Object.keys(set).filter((k) => k !== "updatedAt" && (k === "lockSecret" ? set.lockSecret !== job.lockSecret && !!set.lockSecret : norm((set as Record<string, unknown>)[k]) !== norm((job as Record<string, unknown>)[k])))
    .map((k) => (k === "lockSecret" ? "lockType" : k)).filter((k, i, a) => a.indexOf(k) === i);
  await tx.insert(s.auditLogs).values({ businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "updated", changes: { fields } });
  if (fields.length) await logEvent(tx, session, job, null, `Details edited: ${fields.map((f) => FIELD_LABEL[f] ?? f).join(", ")}`);
  // the draft bill follows the customer
  if (recustomer && job.saleDocumentId) {
    const lines = (await currentLines(tx, job)).map((l) => l.input);
    await saveDraft(tx, session, { ...job, contactId: input.contactId! }, lines);
  }
  if (input.estimate !== undefined && job.saleDocumentId) {
    const [d] = await tx.select({ total: s.documents.grandTotal }).from(s.documents).where(eq(s.documents.id, job.saleDocumentId));
    await checkEstimate(tx, session, { ...job, estimate: set.estimate ?? null }, d?.total ?? "0");
  }
  return { id: job.id };
}

/** Move between open statuses (Deliver / Cancel have their own functions). */
export async function changeStatus(tx: Tx, session: Session, input: { jobId: number; to: RepairStatus; note?: string | null }) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  if (!isOpenStatus(input.to)) throw new AppError(input.to === "delivered" ? "Use Deliver to hand the device over and bill it" : "Use Cancel / Return unrepaired to close the job", undefined, "CONFLICT");
  if (input.to === job.status) return { status: job.status };
  assertMove(job.status, input.to);
  await logEvent(tx, session, job, input.to, input.note ?? null);
  await tx.update(s.repairJobs).set({ status: input.to, updatedAt: new Date(), ...(input.to === "ready" ? { readyAt: new Date() } : {}) }).where(eq(s.repairJobs.id, job.id));
  return { status: input.to };
}

export async function assignTechnician(tx: Tx, session: Session, input: { jobId: number; technicianId: number | null }) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  await assertTechnician(tx, session, input.technicianId);
  if (job.technicianId === input.technicianId) return { technicianId: job.technicianId };
  const [u] = input.technicianId ? await tx.select({ n: s.users.firstName }).from(s.users).where(eq(s.users.id, input.technicianId)) : [];
  await tx.update(s.repairJobs).set({ technicianId: input.technicianId, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await logEvent(tx, session, job, null, input.technicianId ? `Technician: ${u?.n ?? input.technicianId}` : "Technician removed");
  return { technicianId: input.technicianId };
}

// ───────────────────────────── parts & labour ─────────────────────────────
/** Add a part or a labour line to the job bill. Stock does not move yet; a part with no stock here only warns. */
export async function addLine(tx: Tx, session: Session, input: z.infer<typeof lineInSchema>) {
  const bid = session.business!.id;
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  const lines = await currentLines(tx, job);
  let line: LineIn; let name: string; let warning: string | null = null;
  const editPrice = can(session, "repair.edit_price");
  const rs = repairSettings(session.business!.settings);
  if (input.kind === "labour" && !input.variationId) {
    if (!input.description) throw new AppError("Say what work was done", "description");
    if (input.unitPrice == null) throw new AppError("Enter the charge", "unitPrice");
    const svc = await serviceProduct(tx, bid, "repair_service");
    line = { ...blankLine(), variationId: svc.variationId, quantity: input.quantity, unitPrice: input.unitPrice, description: input.description };
    name = input.description;
  } else {
    if (!input.variationId) throw new AppError("Pick a product", "variationId");
    const [v] = await tx.select({ id: s.variations.id, price: s.variations.sellPriceInc, cost: s.variations.purchasePriceInc, name: s.products.name, variation: s.variations.name, serialised: s.products.enableSerialNumbers, taxCategoryId: s.products.taxCategoryId })
      .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
      .where(and(eq(s.variations.id, input.variationId), eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt)));
    if (!v) throw new AppError("Product not found", "variationId");
    name = v.variation && v.variation !== "DEFAULT" ? `${v.name} - ${v.variation}` : v.name;
    const price = input.unitPrice != null && editPrice ? input.unitPrice : job.isWarranty ? warrantyPrice(rs, input.kind, Number(v.price), Number(v.cost)) : Number(v.price);
    let serials: string[] | undefined;
    if (v.serialised && input.kind === "part") {
      if (!input.serial) throw new AppError("Scan the IMEI / serial number of this part", "serial");
      if (input.quantity !== 1) throw new AppError("A part with a serial number is added one at a time", "quantity");
      serials = [await pickSerial(tx, session, job, v.id, input.serial)];
    }
    line = { ...blankLine(), variationId: v.id, quantity: input.quantity, unitPrice: price, taxCategoryId: v.taxCategoryId, description: input.description, serials };
    if (input.kind === "part") warning = await stockWarning(tx, bid, job.locationId, v.id, input.quantity + lines.filter((l) => l.input.variationId === v.id).reduce((a, l) => a + l.input.quantity, 0));
  }
  const saved = await saveDraft(tx, session, job, [...lines.map((l) => l.input), line]);
  await logEvent(tx, session, job, null, `Added ${name} × ${input.quantity}`);
  const approval = await checkEstimate(tx, session, job, saved.total);
  return { documentId: saved.id, total: saved.total, warning, waitingApproval: approval };
}

/** Warranty re-entry pricing (Settings › Repair): labour free, parts at cost / free / normal price. */
export function warrantyPrice(rs: Pick<ReturnType<typeof repairSettings>, "warrantyLabour" | "warrantyParts">, kind: "part" | "labour", price: number, cost: number) {
  if (kind === "labour") return rs.warrantyLabour === "free" ? 0 : price;
  return rs.warrantyParts === "free" ? 0 : rs.warrantyParts === "cost" ? (Number.isFinite(cost) ? cost : price) : price;
}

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
  const svc = await serviceProduct(tx, job.businessId, "repair_service");
  const freeText = cur.input.variationId === svc.variationId;
  if (cur.input.serials?.length && input.quantity !== 1) throw new AppError("A part with a serial number is one per line", "quantity");
  const priceChanged = input.unitPrice != null && Math.abs(input.unitPrice - cur.input.unitPrice) > 0.004;
  if (priceChanged && !freeText && !can(session, "repair.edit_price")) throw new AppError("You need permission: repair.edit_price", "unitPrice");
  const next = lines.map((l, j) => (j === i ? { ...l.input, quantity: input.quantity, unitPrice: priceChanged ? input.unitPrice! : l.input.unitPrice } : l.input));
  const saved = await saveDraft(tx, session, job, next);
  await logEvent(tx, session, job, null, `Changed ${cur.name}: × ${input.quantity}${priceChanged ? ` at ${new Decimal(input.unitPrice!).toFixed(2)}` : ""}`);
  const approval = await checkEstimate(tx, session, job, saved.total);
  return { total: saved.total, waitingApproval: approval };
}

export async function removeLine(tx: Tx, session: Session, input: z.infer<typeof removeLineSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  if (job.status === "ready" && !input.reason) throw new AppError("The job is ready — say why the line is removed", "reason");
  const lines = await currentLines(tx, job);
  const cur = lines.find((l) => l.lineId === input.lineId);
  if (!cur) throw new AppError("That line is no longer on the bill — reload the job");
  const saved = await saveDraft(tx, session, job, lines.filter((l) => l.lineId !== input.lineId).map((l) => l.input));
  await logEvent(tx, session, job, null, `Removed ${cur.name}${input.reason ? ` — ${input.reason}` : ""}`);
  return { total: saved.total };
}

// ───────────────────────────── money ─────────────────────────────
export async function takeAdvance(tx: Tx, session: Session, input: { jobId: number; payments: z.infer<typeof moneyLinesSchema> }) {
  const job = await loadJob(tx, session, input.jobId);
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

/** Hand the device back: finalise the job bill (INV number, stock out, advance from the wallet, payments / credit). */
export async function deliver(tx: Tx, session: Session, input: z.infer<typeof deliverSchema>) {
  const job = await loadJob(tx, session, input.jobId);
  assertOpen(job);
  assertMove(job.status, "delivered");
  if (job.isInternal) return deliverInternal(tx, session, job);
  if (repairSettings(session.business!.settings).signatureAtDelivery && !(await hasSignature(tx, job.businessId, "repair_job", job.id, "delivery")))
    throw new AppError("The customer must sign before the device is handed back", "signature");
  const days = input.warrantyDays ?? repairSettings(session.business!.settings).warrantyDays;
  let bill: { id: number; docNo: string | null; due: string; wallet: string } | null = null;
  if (job.saleDocumentId) {
    const lines = (await currentLines(tx, job)).map((l) => l.input);
    const walletAmount = (await batchAdvanceLeft(tx, job)).toNumber();
    const r = await saveSaleTx(tx, session, saleSchema.parse({ id: job.saleDocumentId, status: "final", subType: "repair", contactId: job.contactId, locationId: job.locationId, notes: `Repair job ${job.jobNo}`, lines, payments: input.payments, walletAmount, walletPrefer: { refType: "repair_job", refIds: await sameBatchIds(tx, job) } }));
    bill = { id: r.id, docNo: r.docNo, due: r.due, wallet: r.wallet };
  } else if (input.payments.length) throw new AppError("This job has no bill — nothing to collect", "payments");
  const warrantyUntil = days > 0 ? addDays(today(session), days) : null;
  await tx.update(s.repairJobs).set({ status: "delivered", deliveredAt: new Date(), deliveredBy: session.user.id, warrantyUntil, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await logEvent(tx, session, job, "delivered", bill ? `Billed ${bill.docNo}` : "Delivered — no charge");
  if (bill) await syncDocumentCommissions(tx, session, bill.id); // the technician's commission (modules/commissions.md)
  return { status: "delivered" as const, bill, warrantyUntil };
}

/** Internal (refurbish) job: nothing is billed — the parts leave stock and their cost plus labour goes onto the phone. */
async function deliverInternal(tx: Tx, session: Session, job: Job) {
  const bid = session.business!.id;
  let parts = new Decimal(0), labour = new Decimal(0);
  const docId = job.saleDocumentId;
  if (docId) {
    const rows = await billRows(tx, docId);
    const targets = await stockTargetsFor(tx, bid, rows.map((r) => r.l.variationId));
    const at = new Date();
    for (const r of rows) {
      const t = targets.get(r.l.variationId);
      if (!t) { labour = labour.plus(r.l.lineTotal); continue; }
      const out = await issueStock(tx, { businessId: bid, locationId: job.locationId, variationId: t.variationId, productId: t.productId, documentId: docId, documentLineId: r.l.id, movedAt: at, createdBy: session.user.id,
        type: "adjustment_out", qty: new Decimal(r.l.quantity).mul(t.factor).toDecimalPlaces(4).toString(), allowNegative: false,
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
  await tx.update(s.repairJobs).set({ status: "delivered", deliveredAt: new Date(), deliveredBy: session.user.id, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await logEvent(tx, session, job, "delivered", `Refurbish done — ${cost.toFixed(2)} added to the phone's cost`);
  return { status: "delivered" as const, bill: null, warrantyUntil: null, cost: cost.toFixed(2) };
}

/** Cancel / return unrepaired: the draft bill goes; an optional inspection charge is a small sale. Advance stays in the wallet. */
export async function cancelJob(tx: Tx, session: Session, input: z.infer<typeof cancelSchema>) {
  const job = await loadJob(tx, session, input.jobId);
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
  await tx.update(s.repairJobs).set({ status: input.as, cancelReason: input.reason, saleDocumentId: bill?.id ?? null, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await logEvent(tx, session, job, input.as, input.reason + (bill ? ` · inspection billed ${bill.docNo}` : ""));
  return { status: input.as, bill };
}

/** The device came back: a new job linked to the delivered one; under warranty while the old job's warranty runs. */
export async function reopen(tx: Tx, session: Session, input: { jobId: number; problems?: string[]; description?: string | null; promisedAt?: string | null; technicianId?: number | null }) {
  const job = await loadJob(tx, session, input.jobId);
  if (job.status !== "delivered") throw new AppError("Only a delivered job can come back", undefined, "CONFLICT");
  if (job.isInternal) throw new AppError("An internal job can't come back — start a new refurbish job", undefined, "CONFLICT");
  const warranty = job.warrantyUntil != null && job.warrantyUntil >= today(session);
  const technicianId = input.technicianId !== undefined && can(session, "repair.assign_technician") ? input.technicianId : job.technicianId;
  await assertTechnician(tx, session, technicianId);
  const fresh = await insertJob(tx, session, {
    locationId: job.locationId, contactId: job.contactId, isInternal: false, productId: job.productId, serialId: job.serialId, imei: job.imei, imei2: job.imei2, brand: job.brand, model: job.model, colour: job.colour,
    problems: input.problems?.length ? input.problems : job.problems, description: input.description ? `${input.description} (came back — ${job.jobNo})` : `Came back — ${job.jobNo}`,
    accessoriesIn: [], risks: [], condition: {}, lockType: job.lockType, lockSecret: job.lockSecret,
    promisedAt: input.promisedAt ? atLocalDate(input.promisedAt, session.business!.timeZone) : null,
    technicianId, status: "received", isWarranty: warranty, reopenedFromJobId: job.id,
  });
  await tx.insert(s.auditLogs).values({ businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: fresh.id, action: "reopened", changes: { from: job.jobNo, warranty } });
  await logEvent(tx, session, job, null, `Came back as ${fresh.jobNo}${warranty ? " (warranty)" : ""}`);
  return { id: fresh.id, jobNo: fresh.jobNo, isWarranty: warranty };
}

/** Delete a job taken in by mistake: still received, no parts / labour, no money (repair.delete). */
export async function deleteJob(tx: Tx, session: Session, input: { jobId: number; reason: string }) {
  const job = await loadJob(tx, session, input.jobId);
  if (job.status !== "received") throw new AppError("Only a job still in Received can be deleted — cancel it instead", undefined, "CONFLICT");
  if (job.saleDocumentId) throw new AppError("This job has parts or labour — remove them first, or cancel the job", undefined, "CONFLICT");
  const adv = await advancesFor(tx, job.businessId, "repair_job", job.id);
  if (Number(adv.taken) > 0) throw new AppError("An advance was taken on this job — cancel it instead (the advance stays in the wallet)", undefined, "CONFLICT");
  const [back] = await tx.select({ id: s.repairJobs.id }).from(s.repairJobs).where(and(eq(s.repairJobs.businessId, job.businessId), eq(s.repairJobs.reopenedFromJobId, job.id), isNull(s.repairJobs.deletedAt))).limit(1);
  if (back) throw new AppError("Another job came back from this one — it can't be deleted", undefined, "CONFLICT");
  await tx.update(s.repairJobs).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  if (job.isInternal && job.serialId) await setSerialStatus(tx, session, job.serialId, "in_stock", `Refurbish job ${job.jobNo} deleted`);
  await tx.insert(s.auditLogs).values({ businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "deleted", changes: { jobNo: job.jobNo, reason: input.reason } });
  return { id: job.id };
}

/** A WhatsApp message was opened for the customer: kept on the timeline (click-to-chat can't confirm it was sent). */
export async function logMessage(tx: Tx, session: Session, input: { jobId: number; event: string }) {
  const job = await loadJob(tx, session, input.jobId);
  await logEvent(tx, session, job, null, `WhatsApp message opened: ${input.event.replace(/_/g, " ")}`);
  return { ok: true };
}

export async function rotateToken(tx: Tx, session: Session, input: { jobId: number }) {
  const job = await loadJob(tx, session, input.jobId);
  const token = `${job.businessId}-${newPublicToken()}`;
  await tx.update(s.repairJobs).set({ publicToken: token, updatedAt: new Date() }).where(eq(s.repairJobs.id, job.id));
  await tx.insert(s.auditLogs).values({ businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "token_rotated", changes: {} });
  return { token };
}

/** The PIN / password / pattern — only here, logged every time. */
export async function revealLock(tx: Tx, session: Session, input: { jobId: number }) {
  const job = await loadJob(tx, session, input.jobId);
  if (job.lockType === "none" || !job.lockSecret) return { lockType: "none", secret: null as string | null };
  let secret: string;
  try { secret = await open(job.lockSecret); } catch { throw new AppError("The lock can't be read on this install (encryption key missing or changed)"); }
  await tx.insert(s.auditLogs).values({ businessId: job.businessId, userId: session.user.id, entity: "repair_job", entityId: job.id, action: "lock_revealed", changes: { lockType: job.lockType } });
  return { lockType: job.lockType, secret };
}

// ───────────────────────────── reads ─────────────────────────────
export const REPAIR_TABS = ["open", "waiting_parts", "ready", "overdue", "delivered", "cancelled"] as const;
export type RepairTab = (typeof REPAIR_TABS)[number];
const OPEN_SQL = sql.raw(`('${REPAIR_OPEN.join("','")}')`);
const tabSql = (tab: RepairTab) => ({
  open: sql`j.status in ${OPEN_SQL}`,
  waiting_parts: sql`j.status = 'waiting_parts'`,
  ready: sql`j.status = 'ready'`,
  overdue: sql`(j.status in ${OPEN_SQL} and j.status <> 'ready' and j.promised_at < now())`,
  delivered: sql`j.status = 'delivered'`,
  cancelled: sql`j.status in ('cancelled','returned_unrepaired')`,
})[tab];

function scopeSql(session: Session) {
  const me = session.user.id; const sc = repairScope(session);
  const loc = can(session, "location.access_all") ? sql`` : session.locationIds.length ? sql`and j.location_id in ${session.locationIds}` : sql`and false`;
  const who = sc === "all" ? sql`` : sc === "assigned" ? sql`and j.technician_id = ${me}` : sc === "own" ? sql`and (j.created_by = ${me} or j.technician_id = ${me})` : sql`and false`;
  return sql`j.business_id = ${session.business!.id} and j.deleted_at is null ${loc} ${who}`;
}
const ADV_LEFT = sql`coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)) from payments p
  where p.business_id = j.business_id and p.ref_type = 'repair_job' and p.ref_id = j.id and p.purpose = 'payment' and p.direction = 'in' and not p.is_refund and p.deleted_at is null), 0)`;

export type RepairListRow = { id: number; jobNo: string; batchNo: string | null; createdAt: string; status: RepairStatus; promisedAt: string | null; brand: string | null; model: string | null; imei: string | null; problems: string[];
  isWarranty: boolean; isInternal: boolean; customer: string; mobile: string; technician: string | null; total: string; due: string; overdue: boolean };

/** List / board filter: a technician id, "me", or "none" (unassigned). */
function techSql(session: Session, tech: string | undefined) {
  if (!tech) return sql``;
  if (tech === "none") return sql`and j.technician_id is null`;
  const id = tech === "me" ? session.user.id : Number(tech);
  return Number.isInteger(id) && id > 0 ? sql`and j.technician_id = ${id}` : sql``;
}
const locSql = (locationId: number | null | undefined) => (locationId ? sql`and j.location_id = ${locationId}` : sql``);

export async function listJobs(session: Session, q: { tab?: string; q?: string; page?: number; pageSize?: number; tech?: string; locationId?: number | null; warranty?: boolean }) {
  const db = await getDb();
  const tab: RepairTab = (REPAIR_TABS as readonly string[]).includes(q.tab ?? "") ? (q.tab as RepairTab) : "open";
  const term = (q.q ?? "").trim();
  const like = `%${term}%`;
  const search = term ? sql`and (j.job_no ilike ${like} or j.batch_no ilike ${like} or j.imei ilike ${`%${normaliseSerial(term)}%`} or j.imei_2 ilike ${`%${normaliseSerial(term)}%`} or c.display_name ilike ${like} or c.mobile ilike ${like} or j.model ilike ${like} or j.brand ilike ${like})` : sql``;
  const size = q.pageSize ?? 50; const page = Math.max(1, q.page ?? 1);
  const filters = sql`${techSql(session, q.tech)} ${locSql(q.locationId)} ${q.warranty ? sql`and j.is_warranty` : sql``}`;
  const base = sql`from repair_jobs j join contacts c on c.id = j.contact_id where ${scopeSql(session)} ${search} ${filters}`;
  const [counts] = await db.execute<Record<RepairTab, number>>(sql`select
      count(*) filter (where ${tabSql("open")})::int as open, count(*) filter (where ${tabSql("waiting_parts")})::int as waiting_parts,
      count(*) filter (where ${tabSql("ready")})::int as ready, count(*) filter (where ${tabSql("overdue")})::int as overdue,
      count(*) filter (where ${tabSql("delivered")})::int as delivered, count(*) filter (where ${tabSql("cancelled")})::int as cancelled ${base}`);
  const rows = await db.execute<RepairListRow>(sql`
    select j.id::int as id, j.job_no as "jobNo", j.batch_no as "batchNo", j.created_at::text as "createdAt", j.status, j.promised_at::text as "promisedAt", j.brand, j.model, j.imei, j.problems,
           j.is_warranty as "isWarranty", j.is_internal as "isInternal", c.display_name as customer, c.mobile,
           nullif(trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), '') as technician,
           coalesce(d.grand_total, 0)::text as total,
           (case when d.status = 'final' then greatest(d.grand_total - d.paid_total, 0) else greatest(coalesce(d.grand_total, 0) - ${ADV_LEFT}, 0) end)::text as due,
           (j.status in ${OPEN_SQL} and j.status <> 'ready' and j.promised_at < now()) as overdue
      from repair_jobs j join contacts c on c.id = j.contact_id
      left join users u on u.id = j.technician_id
      left join documents d on d.id = j.sale_document_id
     where ${scopeSql(session)} ${search} ${filters} and ${tabSql(tab)}
     order by ${tab === "delivered" || tab === "cancelled" ? sql`j.updated_at desc nulls last, j.id desc` : tab === "overdue" || tab === "ready" ? sql`j.promised_at nulls last, j.id` : sql`j.id desc`}
     limit ${size} offset ${(page - 1) * size}`);
  const total = Number(counts?.[tab] ?? 0);
  return { tab, rows: [...rows], counts: counts ?? { open: 0, waiting_parts: 0, ready: 0, overdue: 0, delivered: 0, cancelled: 0 }, page, pages: Math.max(1, Math.ceil(total / size)) };
}

/** One job with its bill, money and timeline — or null when it is not this user's to see. The lock secret never leaves. */
export async function getJob(session: Session, id: number) {
  const db = await getDb(); const bid = session.business!.id;
  const [job] = await db.select().from(s.repairJobs).where(and(eq(s.repairJobs.id, id), eq(s.repairJobs.businessId, bid), isNull(s.repairJobs.deletedAt)));
  if (!job || !canSeeJob(session, job)) return null;
  const { lockSecret, ...safe } = job;
  const [contact] = await db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, altMobile: s.contacts.alternateNumber }).from(s.contacts).where(eq(s.contacts.id, job.contactId));
  const [loc] = await db.select({ name: s.locations.name }).from(s.locations).where(eq(s.locations.id, job.locationId));
  const users = await db.select({ id: s.users.id, first: s.users.firstName, last: s.users.lastName }).from(s.users).where(and(eq(s.users.businessId, bid), eq(s.users.isActive, true))).orderBy(s.users.firstName);
  const userName = (uid: number | null) => { const u = users.find((x) => x.id === uid); return u ? `${u.first} ${u.last ?? ""}`.trim() : null; };
  const [serial] = job.serialId ? await db.select({ id: s.productSerials.id, number: s.productSerials.serialNumber, status: s.productSerials.status, warrantyUntil: s.productSerials.warrantyUntil, productName: s.products.name, soldAt: s.productSerials.soldAt })
    .from(s.productSerials).innerJoin(s.products, eq(s.products.id, s.productSerials.productId)).where(eq(s.productSerials.id, job.serialId)) : [];
  const [product] = job.productId ? await db.select({ name: s.products.name }).from(s.products).where(eq(s.products.id, job.productId)) : [];
  const [doc] = job.saleDocumentId ? await db.select({ id: s.documents.id, docNo: s.documents.docNo, status: s.documents.status, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, publicId: s.documents.publicId }).from(s.documents).where(eq(s.documents.id, job.saleDocumentId)) : [];
  const showCost = can(session, "repair.view_part_cost");
  const svc = doc ? (await db.select({ id: s.variations.id }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).where(and(eq(s.products.businessId, bid), eq(s.products.sku, `SVC-REPAIR-${bid}`))).limit(1))[0] : undefined;
  const lines: BillLine[] = doc ? (await billRows(db, doc.id)).map((r) => ({
    lineId: r.l.id, lineNo: r.l.lineNo, variationId: r.l.variationId, productId: r.l.productId, name: r.l.description || (r.variationName && r.variationName !== "DEFAULT" ? `${r.productName} - ${r.variationName}` : r.productName),
    description: r.l.description, kind: (r.manageStock || r.stockFrom != null) && r.l.variationId !== svc?.id ? "part" : "labour", quantity: r.l.quantity, unitPrice: r.l.unitPriceInc, lineTotal: r.l.lineTotal, serials: r.l.serialNumbers ?? [],
    unitCost: showCost && (r.manageStock || r.stockFrom != null) ? r.cost : null,
  })) : [];
  const adv = await advancesFor(db, bid, "repair_job", job.id);
  const total = new Decimal(doc?.grandTotal ?? 0);
  const final = doc?.status === "final";
  const paid = new Decimal(final ? doc!.paidTotal : 0);
  const due = final ? Decimal.max(total.minus(paid), 0) : Decimal.max(total.minus(adv.left), 0);
  const events = await db.select({ id: s.repairStatusEvents.id, from: s.repairStatusEvents.fromStatus, to: s.repairStatusEvents.toStatus, note: s.repairStatusEvents.note, userId: s.repairStatusEvents.userId, at: s.repairStatusEvents.at })
    .from(s.repairStatusEvents).where(and(eq(s.repairStatusEvents.jobId, job.id), eq(s.repairStatusEvents.businessId, bid))).orderBy(desc(s.repairStatusEvents.at), desc(s.repairStatusEvents.id));
  const pays = await db.select({ id: s.payments.id, amount: s.payments.amount, at: s.payments.paidAt, method: s.paymentMethods.name }).from(s.payments).innerJoin(s.paymentMethods, eq(s.paymentMethods.id, s.payments.paymentMethodId))
    .where(and(eq(s.payments.businessId, bid), eq(s.payments.refType, "repair_job"), eq(s.payments.refId, job.id), isNull(s.payments.deletedAt))).orderBy(desc(s.payments.paidAt));
  const linked = await db.select({ id: s.repairJobs.id, jobNo: s.repairJobs.jobNo, status: s.repairJobs.status, reopenedFrom: s.repairJobs.reopenedFromJobId, batchNo: s.repairJobs.batchNo, brand: s.repairJobs.brand, model: s.repairJobs.model }).from(s.repairJobs)
    .where(and(eq(s.repairJobs.businessId, bid), isNull(s.repairJobs.deletedAt), sql`(${s.repairJobs.reopenedFromJobId} = ${job.id} or ${s.repairJobs.id} = ${job.reopenedFromJobId ?? 0} ${job.batchNo ? sql`or ${s.repairJobs.batchNo} = ${job.batchNo}` : sql``})`, sql`${s.repairJobs.id} <> ${job.id}`));
  return {
    job: { ...safe, hasLock: job.lockType !== "none" && !!lockSecret },
    customer: contact ?? null, locationName: loc?.name ?? "", technicianName: userName(job.technicianId), createdByName: userName(job.createdBy), deliveredByName: userName(job.deliveredBy),
    serial: serial ?? null, productName: product?.name ?? serial?.productName ?? null,
    bill: doc ? { id: doc.id, docNo: doc.docNo, status: doc.status, publicId: doc.publicId } : null,
    lines,
    money: { estimate: job.estimate, total: total.toFixed(2), advanceTaken: new Decimal(adv.taken).toFixed(2), advanceLeft: Decimal.max(new Decimal(adv.left), 0).toFixed(2), paid: paid.toFixed(2), due: due.toFixed(2) },
    timeline: [
      ...events.map((e) => ({ kind: "event" as const, id: `e${e.id}`, at: e.at.toISOString(), from: e.from, to: e.to, note: e.note, user: userName(e.userId) })),
      ...pays.map((p) => ({ kind: "payment" as const, id: `p${p.id}`, at: p.at.toISOString(), from: null, to: null, note: `Advance ${new Decimal(p.amount).toFixed(2)} · ${p.method}`, user: null })),
    ].sort((a, b) => b.at.localeCompare(a.at)),
    reopenedFrom: linked.find((l) => l.id === job.reopenedFromJobId) ?? null,
    cameBackAs: linked.filter((l) => l.reopenedFrom === job.id),
    batch: job.batchNo ? linked.filter((l) => l.batchNo === job.batchNo) : [],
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

/** Parts / labour search for the job page: stock at the job's location; cost only with repair.view_part_cost. */
export async function searchParts(session: Session, q: string, locationId: number) {
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`;
  const rows = await db.select({
    variationId: s.variations.id, name: s.products.name, variation: s.variations.name, sku: s.variations.sku, price: s.variations.sellPriceInc, cost: s.variations.purchasePriceInc,
    manageStock: s.products.manageStock, serialised: s.products.enableSerialNumbers,
    stock: sql<string>`coalesce((select qty_on_hand from stock_levels sl where sl.variation_id = ${s.variations.id} and sl.location_id = ${locationId}), 0)::text`,
  }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
    .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true), sql`${s.products.sku} <> ${`SVC-REPAIR-${bid}`}`,
      q.trim() ? sql`(${s.products.name} ilike ${term} or ${s.variations.sku} ilike ${term} or ${s.variations.barcode} = ${q.trim()} or (${s.variations.name} <> 'DEFAULT' and ${s.variations.name} ilike ${term}))` : undefined))
    .orderBy(s.products.name, s.variations.id).limit(15);
  const cost = can(session, "repair.view_part_cost");
  return rows.map((r) => ({ ...r, name: r.variation && r.variation !== "DEFAULT" ? `${r.name} - ${r.variation}` : r.name, cost: cost ? r.cost : null }));
}

/** Whether an IMEI is one we sold (New job fills the product and shows the warranty badge), plus its recent jobs. */
export async function imeiInfo(session: Session, imei: string) {
  const n = normaliseSerial(imei);
  if (n.length < 4) return null;
  const db = await getDb(); const bid = session.business!.id;
  const [ser] = await db.select({ id: s.productSerials.id, status: s.productSerials.status, warrantyUntil: s.productSerials.warrantyUntil, productId: s.productSerials.productId, productName: s.products.name, soldAt: s.productSerials.soldAt })
    .from(s.productSerials).innerJoin(s.products, eq(s.products.id, s.productSerials.productId))
    .where(and(eq(s.productSerials.businessId, bid), sql`(${s.productSerials.serialNumber} = ${n} or ${s.productSerials.serial2} = ${n})`)).limit(1);
  const jobs = await db.select({ id: s.repairJobs.id, jobNo: s.repairJobs.jobNo, status: s.repairJobs.status, warrantyUntil: s.repairJobs.warrantyUntil, deliveredAt: s.repairJobs.deliveredAt })
    .from(s.repairJobs).where(and(eq(s.repairJobs.businessId, bid), isNull(s.repairJobs.deletedAt), sql`(${s.repairJobs.imei} = ${n} or ${s.repairJobs.imei2} = ${n})`)).orderBy(desc(s.repairJobs.id)).limit(5);
  const td = today(session);
  return {
    sold: ser && ser.status === "sold" ? { productId: ser.productId, productName: ser.productName, soldAt: ser.soldAt?.toISOString() ?? null, warrantyUntil: ser.warrantyUntil, inWarranty: !!ser.warrantyUntil && ser.warrantyUntil >= td } : null,
    jobs: jobs.map((j) => ({ ...j, deliveredAt: j.deliveredAt?.toISOString() ?? null, inWarranty: !!j.warrantyUntil && j.warrantyUntil >= td })),
  };
}

// ───────────────────────────── public tracking (/t/[token]) ─────────────────────────────
export const TRACK_TOKEN_RE = /^\d+-[A-Za-z0-9_-]{22}$/;
export type TrackView = { jobNo: string; device: string; status: RepairStatus; promisedAt: string | null; readyAt: string | null; deliveredAt: string | null; createdAt: string; warrantyUntil: string | null;
  total: string; paid: string; due: string; estimate: string | null; statusLabel: string; businessId: number; locationId: number; businessName: string; currencySymbol: string; timeZone: string; countryId: number | null };

/**
 * What the customer's tracking link shows. Selected column by column on purpose: never the lock, notes, costs, the
 * technician or other jobs. Null for an unknown / malformed token.
 */
export async function trackJobTx(db: Tx, token: string): Promise<TrackView | null> {
  if (!TRACK_TOKEN_RE.test(token)) return null;
  const [r] = await db.execute<{ id: number; business_id: number; location_id: number; job_no: string; brand: string | null; model: string | null; colour: string | null; status: RepairStatus; promised_at: string | null; ready_at: string | null; delivered_at: string | null;
    created_at: string; warranty_until: string | null; estimate: string | null; total: string | null; paid: string | null; doc_status: string | null; business_name: string; currency_symbol: string | null; time_zone: string | null; country_id: number | null; adv_left: string; settings: Record<string, unknown> | null }>(sql`
    select j.id::int as id, j.business_id::int as business_id, j.location_id::int as location_id, j.job_no, j.brand, j.model, j.colour, j.status,
           j.promised_at::text as promised_at, j.ready_at::text as ready_at, j.delivered_at::text as delivered_at, j.created_at::text as created_at, j.warranty_until::text as warranty_until, j.estimate::text as estimate,
           d.grand_total::text as total, d.paid_total::text as paid, d.status as doc_status, b.name as business_name, b.currency_symbol, b.time_zone, b.country_id::int as country_id, b.settings, (${ADV_LEFT})::text as adv_left
      from repair_jobs j join businesses b on b.id = j.business_id
      left join documents d on d.id = j.sale_document_id
     where j.public_token = ${token} and j.deleted_at is null and not j.is_internal`);
  if (!r) return null;
  const total = new Decimal(r.total ?? 0);
  const final = r.doc_status === "final";
  const paid = final ? new Decimal(r.paid ?? 0) : Decimal.min(Decimal.max(new Decimal(r.adv_left), 0), total);
  return {
    jobNo: r.job_no, device: [r.brand, r.model, r.colour].filter(Boolean).join(" · ") || "Device", status: r.status, promisedAt: r.promised_at, readyAt: r.ready_at, deliveredAt: r.delivered_at, createdAt: r.created_at, warrantyUntil: r.warranty_until,
    total: total.toFixed(2), paid: paid.toFixed(2), due: Decimal.max(total.minus(paid), 0).toFixed(2), estimate: r.estimate != null ? new Decimal(r.estimate).toFixed(2) : null,
    statusLabel: statusLabels(repairSettings(r.settings))[r.status] ?? r.status,
    businessId: Number(r.business_id), locationId: Number(r.location_id), businessName: r.business_name, currencySymbol: r.currency_symbol ?? "₹", timeZone: r.time_zone ?? "Asia/Kolkata", countryId: r.country_id ?? null,
  };
}
export async function trackJob(token: string) { return trackJobTx(await getDb(), token); }

/** Job ids → batch siblings for the job card (one card per batch). */
export async function batchJobIds(session: Session, job: { id: number; batchNo: string | null }) {
  if (!job.batchNo) return [job.id];
  const db = await getDb();
  const rows = await db.select({ id: s.repairJobs.id, locationId: s.repairJobs.locationId, technicianId: s.repairJobs.technicianId, createdBy: s.repairJobs.createdBy }).from(s.repairJobs)
    .where(and(eq(s.repairJobs.businessId, session.business!.id), eq(s.repairJobs.batchNo, job.batchNo), isNull(s.repairJobs.deletedAt))).orderBy(asc(s.repairJobs.id));
  return rows.filter((r) => canSeeJob(session, r)).map((r) => r.id);
}

/** Save Settings › Repair (merged into businesses.settings.repair). */
export async function saveRepairSettings(tx: Tx, session: Session, value: ReturnType<typeof repairSettings>) {
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{repair}', ${JSON.stringify(value)}::jsonb), updated_at = now() where id = ${session.business!.id}`);
  await tx.insert(s.auditLogs).values({ businessId: session.business!.id, userId: session.user.id, entity: "business", entityId: session.business!.id, action: "repair_settings", changes: {} });
}


// ───────────────────────────── technician board ─────────────────────────────
export type BoardCard = { id: number; jobNo: string; status: RepairStatus; brand: string | null; model: string | null; colour: string | null; problems: string[]; promisedAt: string | null; createdAt: string;
  technicianId: number | null; technician: string | null; customer: string; isWarranty: boolean; isInternal: boolean; overdue: boolean; total: string };

/** Open jobs for the board (one column per open status), oldest first; `tech` filters like the list. */
export async function boardJobs(session: Session, q: { tech?: string; locationId?: number | null } = {}) {
  const db = await getDb();
  const rows = await db.execute<BoardCard>(sql`
    select j.id::int as id, j.job_no as "jobNo", j.status, j.brand, j.model, j.colour, j.problems, to_json(j.promised_at)#>>'{}' as "promisedAt", to_json(j.created_at)#>>'{}' as "createdAt",
           j.technician_id::int as "technicianId", nullif(trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), '') as technician,
           c.display_name as customer, j.is_warranty as "isWarranty", j.is_internal as "isInternal",
           (j.status <> 'ready' and j.promised_at < now()) as overdue, coalesce(d.grand_total, 0)::text as total
      from repair_jobs j join contacts c on c.id = j.contact_id
      left join users u on u.id = j.technician_id
      left join documents d on d.id = j.sale_document_id
     where ${scopeSql(session)} and j.status in ${OPEN_SQL} ${techSql(session, q.tech)} ${locSql(q.locationId)}
     order by j.promised_at nulls last, j.id
     limit 500`);
  return [...rows];
}

// ───────────────────────────── dashboard widget ─────────────────────────────
/** "Jobs in shop / Ready / Overdue" plus today's in / out and the ready list with phone numbers (scoped like the list). */
export async function repairWidgetData(session: Session) {
  const db = await getDb();
  const tz = session.business!.timeZone ?? "Asia/Kolkata";
  const [k] = await db.execute<{ in_shop: number; ready: number; overdue: number; received_today: number; delivered_today: number; month_revenue: string }>(sql`
    select count(*) filter (where j.status in ${OPEN_SQL})::int as in_shop,
           count(*) filter (where j.status = 'ready')::int as ready,
           count(*) filter (where j.status in ${OPEN_SQL} and j.status <> 'ready' and j.promised_at < now())::int as overdue,
           count(*) filter (where (j.created_at at time zone ${tz})::date = (now() at time zone ${tz})::date)::int as received_today,
           count(*) filter (where j.status = 'delivered' and (j.delivered_at at time zone ${tz})::date = (now() at time zone ${tz})::date)::int as delivered_today,
           coalesce(sum(d.grand_total) filter (where j.status = 'delivered' and d.status = 'final' and date_trunc('month', j.delivered_at at time zone ${tz}) = date_trunc('month', now() at time zone ${tz})), 0)::text as month_revenue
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
  await tx.insert(s.auditLogs).values({ businessId: job.businessId, userId: null, entity: "repair_job", entityId: job.id, action: "customer_approved", changes: { amount: total.toFixed(2), via: "tracking_link" } });
  return { status: back, total: total.toFixed(2) };
}
