import { pgTable, text, integer, timestamp, index } from "drizzle-orm/pg-core";
import { id, fk, softDelete } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";

/**
 * docs/25 M0 §8 — files attached to a record: repair job photos (before / after), a used phone's photos and the seller's
 * ID proof, a rental customer's ID proof. Files sit in the private `attachments` bucket (lib/files/storage.ts) under
 * `<business_id>/<entity>/<entity_id>/<name>`; the browser only ever gets short-lived signed links.
 */
/** `rental_booking`: photos of one rented unit at hand over / take back (keyed by its booking, so a swap keeps each unit's own).
 *  `purchase`: the supplier's bill (kind `bill`) on a purchase document, stored under `<bid>/purchases/<supplier>/<date>/…`
 *  (lib/purchase-bills.ts).
 *  `staff`: a staff member's photo and loose files (docs/32 §3); `staff_document`: the scans of one ID / permit (§4). */
export const ATTACHMENT_ENTITIES = ["repair_job", "used_device", "rental", "contact", "rental_booking", "purchase", "staff", "staff_document"] as const;
export type AttachmentEntity = (typeof ATTACHMENT_ENTITIES)[number];
export const ATTACHMENT_KINDS = ["photo", "before", "after", "id_proof", "document", "signature", "return_photo", "bill"] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

export const attachments = pgTable("attachments", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  entity: text("entity").notNull(),
  entityId: fk("entity_id").notNull(),
  kind: text("kind").notNull().default("photo"),
  storageKey: text("storage_key").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  ...softDelete,
}, (t) => [index("attachments_entity_idx").on(t.businessId, t.entity, t.entityId)]);
