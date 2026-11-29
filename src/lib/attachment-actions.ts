"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { sessionAction } from "@/lib/actions";
import { ATTACHMENT_ENTITIES, ATTACHMENT_KINDS, type AttachmentEntity } from "@/lib/db/schema";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { addAttachment, removeAttachment, listAttachments } from "@/lib/services/attachments";

/** Who may add / remove files on each kind of record (any one of the keys). */
const MAY_EDIT: Record<AttachmentEntity, string[]> = {
  repair_job: ["repair.create", "repair.update", "repair.change_status", "repair.deliver"],
  used_device: ["used_devices.buy", "used_devices.edit"],
  rental: ["rental.create", "rental.update", "rental.handover", "rental.take_back"],
  contact: ["contact.customer.create", "contact.customer.update"],
  rental_booking: ["rental.update", "rental.handover", "rental.take_back"],
  // docs/32: a staff member's photo and the scans of their papers
  staff: ["hrm.manage"],
  staff_document: ["hrm.manage"],
  purchase: ["purchase.attach_bill"],
};
const MAY_VIEW: Record<AttachmentEntity, string[]> = {
  repair_job: ["repair.view_all", "repair.view_own", "repair.view_assigned_only", ...MAY_EDIT.repair_job],
  used_device: ["used_devices.view", ...MAY_EDIT.used_device],
  rental: ["rental.view_all", "rental.view_own", ...MAY_EDIT.rental],
  contact: ["contact.customer.view_all", "contact.customer.view_own", ...MAY_EDIT.contact],
  rental_booking: ["rental.view_all", "rental.view_own", ...MAY_EDIT.rental_booking],
  staff: ["hrm.view", ...MAY_EDIT.staff],
  staff_document: ["hrm.view", ...MAY_EDIT.staff_document],
  purchase: ["purchase.view_attachments", ...MAY_EDIT.purchase],
};
function gate(session: Session, entity: AttachmentEntity, map: Record<AttachmentEntity, string[]>) {
  const keys = map[entity];
  if (!keys.some((k) => can(session, k))) throw new ForbiddenError(keys[0]!);
}
/** The page that shows the record, so a new photo appears after upload (a unit's photos sit on its rental's page). */
function refresh(entity: AttachmentEntity, id: number) {
  if (entity === "rental_booking") revalidatePath("/rentals/[id]", "page");
  else if (entity === "staff_document") revalidatePath("/staff/[id]", "page"); // a paper's scans sit on its person's page
  else revalidatePath(pageOf(entity, id));
}
const pageOf = (entity: AttachmentEntity, id: number) =>
  entity === "repair_job" ? `/repairs/${id}` : entity === "used_device" ? `/used-devices/${id}` : entity === "rental" ? `/rentals/${id}` : entity === "staff" ? `/staff/${id}` : entity === "purchase" ? `/purchases/${id}` : `/contacts/${id}`;

const ref = { entity: z.enum(ATTACHMENT_ENTITIES), entityId: z.coerce.number().int().positive() };

export const uploadAttachmentAction = sessionAction({
  schema: z.object({ ...ref, kind: z.enum(ATTACHMENT_KINDS).default("photo"), file: z.instanceof(File) }),
  run: async (input, session) => {
    gate(session, input.entity, MAY_EDIT);
    const db = await getDb();
    const r = await db.transaction((tx) => addAttachment(tx, session, input));
    refresh(input.entity, input.entityId);
    return r;
  },
});

export const deleteAttachmentAction = sessionAction({
  schema: z.object({ ...ref, id: z.coerce.number().int().positive() }),
  run: async (input, session) => {
    gate(session, input.entity, MAY_EDIT);
    const db = await getDb();
    await db.transaction((tx) => removeAttachment(tx, session, input.id, input));
    refresh(input.entity, input.entityId);
    return { id: input.id };
  },
});

export const listAttachmentsAction = sessionAction({
  schema: z.object(ref),
  run: async (input, session) => {
    gate(session, input.entity, MAY_VIEW);
    const db = await getDb();
    const all = await db.transaction((tx) => listAttachments(tx, session.business!.id, input.entity, input.entityId));
    // a used phone seller's ID proof is personal data: only staff allowed to see the seller get it
    return input.entity === "used_device" && !can(session, "used_devices.view_seller") ? all.filter((a) => a.kind !== "id_proof") : all;
  },
});
