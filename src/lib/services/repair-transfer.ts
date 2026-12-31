import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { AppError } from "@/lib/errors";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { inMyLocations } from "@/lib/auth/locations";
import { assertShopOn } from "./numbering";
import { canSeeJob, logJobEvent } from "./repair";
import { isOpenStatus, repairSettings, statusLabels } from "./repair-settings";
import type { Tx } from "./stock";

/**
 * Repair jobs moved to another branch (modules/repair.md §Transfer to another branch). A job keeps its number, customer,
 * photos, timeline and advance; its parts come from the new branch's stock, because stock only leaves at Deliver.
 */
export const transferSchema = z.object({
  jobIds: z.array(z.coerce.number().int().positive()).min(1, "Tick the jobs to transfer").max(200, "At most 200 jobs at a time"),
  toLocationId: z.coerce.number({ message: "Pick the branch" }).int().positive("Pick the branch"),
  note: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(500).nullable()).default(null),
});

/** The branches a job can go to: every active one of the business, also those the person doesn't work at. Empty = nothing to transfer to. */
export async function transferBranches(session: Session): Promise<Array<{ id: number; name: string }>> {
  if (!can(session, "repair.transfer")) return [];
  const rows = await (await getDb()).select({ id: s.locations.id, name: s.locations.name }).from(s.locations)
    .where(and(eq(s.locations.businessId, session.business!.id), isNull(s.locations.deletedAt), eq(s.locations.isActive, true), eq(s.locations.switchedOff, false))).orderBy(s.locations.name, s.locations.id);
  return rows.length > 1 ? rows.map((r) => ({ id: Number(r.id), name: r.name })) : [];
}

/** Who of these people works at a branch: given it one by one, or every branch through a role or their own permissions (as getSession reads it). */
async function worksAt(tx: Tx, userIds: number[], locationId: number): Promise<Set<number>> {
  if (!userIds.length) return new Set();
  const rows = await tx.execute<{ id: number }>(sql`
    select u.id::int as id from users u where u.id in ${userIds} and (
      exists (select 1 from user_locations ul where ul.user_id = u.id and ul.location_id = ${locationId})
      or (not exists (select 1 from user_permission_overrides o where o.user_id = u.id and o.permission_key = 'location.access_all' and o.effect = 'deny') and (
        exists (select 1 from user_permission_overrides o where o.user_id = u.id and o.permission_key = 'location.access_all' and o.effect <> 'deny')
        or exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and (r.is_system or exists (select 1 from role_permissions rp where rp.role_id = r.id and rp.permission_key = 'location.access_all'))))))`);
  return new Set(rows.map((r) => Number(r.id)));
}

type Job = typeof s.repairJobs.$inferSelect;
type Bill = { id: number; status: string; serials: boolean };

/** The jobs of a list this person can see, with their bills. `lock` = about to move them. */
async function jobsWithBills(tx: Tx, session: Session, ids: number[], lock: boolean): Promise<{ jobs: Job[]; bills: Map<number, Bill> }> {
  const bid = session.business!.id;
  const q = tx.select().from(s.repairJobs).where(and(eq(s.repairJobs.businessId, bid), inArray(s.repairJobs.id, ids), isNull(s.repairJobs.deletedAt))).orderBy(asc(s.repairJobs.id));
  const jobs = (lock ? await q.for("update") : await q).filter((j) => canSeeJob(session, j));
  const billIds = jobs.flatMap((j) => (j.saleDocumentId ? [Number(j.saleDocumentId)] : []));
  const rows = billIds.length ? await tx.execute<Bill>(sql`
    select d.id::int as id, d.status, exists (select 1 from document_lines l where l.document_id = d.id and cardinality(l.serial_numbers) > 0) as serials
      from documents d where d.business_id = ${bid} and d.id in ${billIds} order by d.id ${lock ? sql`for update` : sql``}`) : [];
  return { jobs, bills: new Map(rows.map((d) => [Number(d.id), d])) };
}

/** Why a job stays where it is; null = it can move. `to` = null while no branch is picked. */
function whyStays(session: Session, j: Job, bills: Map<number, Bill>, to: { id: number; name: string } | null, nameOf: (id: number) => string): string | null {
  const bill = j.saleDocumentId ? bills.get(Number(j.saleDocumentId)) : undefined;
  return !isOpenStatus(j.status) ? `it is closed (${statusLabels(repairSettings(session.business!.settings))[j.status] ?? j.status})`
    : j.isInternal ? "it is a refurbish job of the shop's own item"
    : to && Number(j.locationId) === Number(to.id) ? `it is at ${to.name} already`
    : bill && bill.status !== "draft" ? "its bill is final"
    : bill?.serials ? `a part with a serial number was picked from ${nameOf(j.locationId)}. Remove that part first` : null;
}

const branchesOf = async (tx: Tx, bid: number) => {
  const locs = await tx.select({ id: s.locations.id, name: s.locations.name, active: s.locations.isActive, deletedAt: s.locations.deletedAt }).from(s.locations).where(eq(s.locations.businessId, bid));
  return { locs, nameOf: (id: number) => locs.find((l) => Number(l.id) === Number(id))?.name ?? "another branch" };
};

export type TransferPreview = { id: number; jobNo: string; item: string; branch: string; /** why it would stay; null = it moves */ stays: string | null };
/** What a transfer would do, job by job, in the order asked; changes nothing. Jobs the person can't see are left out. */
export async function previewTransfer(session: Session, jobIds: number[], toLocationId: number | null): Promise<TransferPreview[]> {
  if (!can(session, "repair.transfer") || !jobIds.length) return [];
  const db = (await getDb()) as unknown as Tx;
  const { locs, nameOf } = await branchesOf(db, session.business!.id), to = locs.find((l) => Number(l.id) === toLocationId) ?? null;
  const { jobs, bills } = await jobsWithBills(db, session, jobIds, false), byId = new Map(jobs.map((j) => [Number(j.id), j]));
  return [...new Set(jobIds)].flatMap((id) => { const j = byId.get(id); return j ? [{ id, jobNo: j.jobNo, item: [j.brand, j.model].filter(Boolean).join(" "), branch: nameOf(j.locationId), stays: whyStays(session, j, bills, to, nameOf) }] : []; });
}

export type TransferResult = { moved: Array<{ id: number; jobNo: string }>; skipped: Array<{ id: number; jobNo: string; reason: string }>; to: string; /** the branches the jobs left, for the live lists */ from: number[]; /** the person can open jobs of the new branch */ mine: boolean };

/** Moves what can move and says why the rest stayed; refuses when nothing can. */
export async function transferJobs(tx: Tx, session: Session, input: z.infer<typeof transferSchema>): Promise<TransferResult> {
  if (!can(session, "repair.transfer")) throw new ForbiddenError("repair.transfer");
  const bid = session.business!.id;
  const { locs, nameOf } = await branchesOf(tx, bid);
  const to = locs.find((l) => Number(l.id) === input.toLocationId);
  if (!to || to.deletedAt || !to.active) throw new AppError("Pick a branch from the list", "toLocationId");
  await assertShopOn(tx as never, bid, input.toLocationId);

  const { jobs, bills } = await jobsWithBills(tx, session, input.jobIds, true);
  if (!jobs.length) throw new AppError("Job not found");
  const there = await worksAt(tx, [...new Set(jobs.flatMap((j) => (j.technicianId ? [Number(j.technicianId)] : [])))], input.toLocationId);

  const moved: TransferResult["moved"] = [], skipped: TransferResult["skipped"] = [], from = new Set<number>();
  for (const j of jobs) {
    const bill = j.saleDocumentId ? bills.get(Number(j.saleDocumentId)) : undefined;
    const why = whyStays(session, j, bills, to, nameOf);
    if (why) { skipped.push({ id: j.id, jobNo: j.jobNo, reason: why }); continue; }
    const cleared = !!j.technicianId && !there.has(Number(j.technicianId));
    await tx.update(s.repairJobs).set({ locationId: input.toLocationId, ...(cleared ? { technicianId: null } : {}), updatedAt: new Date() }).where(eq(s.repairJobs.id, j.id));
    if (bill) await tx.update(s.documents).set({ locationId: input.toLocationId, updatedAt: new Date() }).where(and(eq(s.documents.id, bill.id), eq(s.documents.businessId, bid), eq(s.documents.status, "draft")));
    // the item leaves the bench: a clock still running on it stops
    await tx.update(s.repairTimeLogs).set({ endedAt: new Date() }).where(and(eq(s.repairTimeLogs.businessId, bid), eq(s.repairTimeLogs.jobId, j.id), isNull(s.repairTimeLogs.endedAt)));
    await logJobEvent(tx, session, j, null, `Transferred from ${nameOf(j.locationId)} to ${to.name}${cleared ? " (technician cleared)" : ""}${input.note ? `: ${input.note}` : ""}`);
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_job", entityId: j.id, action: "transferred", changes: { from: Number(j.locationId), to: input.toLocationId, note: input.note, ...(cleared ? { technicianCleared: Number(j.technicianId) } : {}) } });
    moved.push({ id: j.id, jobNo: j.jobNo }); from.add(Number(j.locationId));
  }
  if (!moved.length) throw new AppError(skipped.length === 1 ? `${skipped[0]!.jobNo} can't be moved: ${skipped[0]!.reason}` : `None of these jobs can be moved. ${skipped.slice(0, 3).map((x) => `${x.jobNo}: ${x.reason}`).join("; ")}`, undefined, "CONFLICT");
  return { moved, skipped, to: to.name, from: [...from], mine: inMyLocations(session, input.toLocationId) };
}
