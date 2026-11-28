import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import type { AttachmentEntity, AttachmentKind } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { uploadFile, signedUrl, deleteFile } from "@/lib/files/storage";
import type { Tx } from "./stock";

/**
 * docs/25 M0 §8 — photos and documents on a record. The file goes to storage first, then the row is written; a failed
 * row write leaves an orphan file at worst (never a row pointing at nothing). Reads hand out 1-hour signed links.
 */

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const OK_TYPES = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/;

/** The record must exist in this business (an attachment can't be hung on another shop's job). */
async function assertOwned(tx: Tx, businessId: number, entity: AttachmentEntity, entityId: number) {
  // docs/32: a staff member is a row of users; a paper is one of theirs
  if (entity === "staff" || entity === "staff_document") {
    const st = entity === "staff" ? s.users : s.staffDocuments;
    const [hit] = await tx.select({ id: st.id }).from(st).where(and(eq(st.id, entityId), eq(st.businessId, businessId))).limit(1);
    if (!hit) throw new AppError("That record was not found");
    return;
  }
  const t = entity === "repair_job" ? s.repairJobs : entity === "used_device" ? s.productSerials : entity === "rental" ? s.rentalOrders : entity === "rental_booking" ? s.rentalBookings : s.contacts;
  const [hit] = await tx.select({ id: t.id }).from(t).where(and(eq(t.id, entityId), eq(t.businessId, businessId))).limit(1);
  if (!hit) throw new AppError("That record was not found");
}

export type AttachmentView = { id: number; kind: string; fileName: string; contentType: string; size: number; url: string; createdAt: string };

export async function listAttachments(tx: Tx, businessId: number, entity: AttachmentEntity, entityId: number): Promise<AttachmentView[]> {
  const rows = await tx.select().from(s.attachments)
    .where(and(eq(s.attachments.businessId, businessId), eq(s.attachments.entity, entity), eq(s.attachments.entityId, entityId), isNull(s.attachments.deletedAt)))
    .orderBy(asc(s.attachments.id));
  return Promise.all(rows.map(async (r) => ({
    id: r.id, kind: r.kind, fileName: r.fileName, contentType: r.contentType, size: r.size, createdAt: r.createdAt.toISOString(),
    url: await signedUrl("attachments", r.storageKey).catch(() => ""),
  })));
}

/** Files of several records of one kind at once (a rental's units), keyed by record id. */
export async function listAttachmentsMany(tx: Tx, businessId: number, entity: AttachmentEntity, entityIds: number[]): Promise<Map<number, AttachmentView[]>> {
  const out = new Map<number, AttachmentView[]>();
  if (!entityIds.length) return out;
  const rows = await tx.select().from(s.attachments)
    .where(and(eq(s.attachments.businessId, businessId), eq(s.attachments.entity, entity), inArray(s.attachments.entityId, entityIds), isNull(s.attachments.deletedAt)))
    .orderBy(asc(s.attachments.id));
  for (const r of rows) {
    const v = { id: r.id, kind: r.kind, fileName: r.fileName, contentType: r.contentType, size: r.size, createdAt: r.createdAt.toISOString(), url: await signedUrl("attachments", r.storageKey).catch(() => "") };
    out.set(Number(r.entityId), [...(out.get(Number(r.entityId)) ?? []), v]);
  }
  return out;
}

/** How many ID-proof files a record has (used to enforce "ID proof required" settings). */
export async function countAttachments(tx: Tx, businessId: number, entity: AttachmentEntity, entityId: number, kind?: AttachmentKind) {
  const rows = await tx.select({ id: s.attachments.id }).from(s.attachments)
    .where(and(eq(s.attachments.businessId, businessId), eq(s.attachments.entity, entity), eq(s.attachments.entityId, entityId), isNull(s.attachments.deletedAt),
      ...(kind ? [eq(s.attachments.kind, kind)] : [])));
  return rows.length;
}

/** Signatures (kind `signature`) are named by the moment they were taken: intake, delivery, handover. */
export const SIGNATURE_MOMENTS = ["intake", "delivery", "handover"] as const;
export type SignatureMoment = (typeof SIGNATURE_MOMENTS)[number];
export const signatureFileName = (m: SignatureMoment) => `signature-${m}.png`;

/** Has the customer signed this record at that moment? */
export async function hasSignature(tx: Tx, businessId: number, entity: AttachmentEntity, entityId: number, moment: SignatureMoment) {
  const [hit] = await tx.select({ id: s.attachments.id }).from(s.attachments)
    .where(and(eq(s.attachments.businessId, businessId), eq(s.attachments.entity, entity), eq(s.attachments.entityId, entityId), eq(s.attachments.kind, "signature"),
      eq(s.attachments.fileName, signatureFileName(moment)), isNull(s.attachments.deletedAt))).limit(1);
  return !!hit;
}

export async function addAttachment(tx: Tx, session: Session, o: { entity: AttachmentEntity; entityId: number; kind: AttachmentKind; file: File }) {
  const bid = session.business!.id;
  const f = o.file;
  if (!f || !f.size) throw new AppError("Pick a file", "file");
  if (f.size > MAX_ATTACHMENT_BYTES) throw new AppError("The file is larger than 5 MB", "file");
  if (!OK_TYPES.test(f.type)) throw new AppError("Only photos (JPG, PNG, WebP, HEIC) and PDF files", "file");
  await assertOwned(tx, bid, o.entity, o.entityId);
  // a signature is a PNG drawn on screen, saved under its moment's name (hasSignature reads it)
  if (o.kind === "signature" && (f.type !== "image/png" || !SIGNATURE_MOMENTS.some((m) => f.name === signatureFileName(m)))) throw new AppError("A signature must be drawn on screen", "file");
  const safe = (f.name || "file").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-60);
  const key = `${bid}/${o.entity}/${o.entityId}/${crypto.randomUUID()}-${safe}`;
  await uploadFile("attachments", key, new Uint8Array(await f.arrayBuffer()), f.type);
  const [row] = await tx.insert(s.attachments).values({
    businessId: bid, entity: o.entity, entityId: o.entityId, kind: o.kind, storageKey: key, fileName: f.name || safe, contentType: f.type, size: f.size, createdBy: session.user.id,
  }).returning({ id: s.attachments.id });
  return { id: row!.id };
}

export async function removeAttachment(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [row] = await tx.update(s.attachments).set({ deletedAt: new Date() })
    .where(and(eq(s.attachments.id, id), eq(s.attachments.businessId, bid), isNull(s.attachments.deletedAt)))
    .returning({ key: s.attachments.storageKey, entity: s.attachments.entity, entityId: s.attachments.entityId });
  if (!row) throw new AppError("That file was not found");
  await deleteFile("attachments", row.key).catch(() => undefined); // the row is already gone from every screen
  return row;
}
