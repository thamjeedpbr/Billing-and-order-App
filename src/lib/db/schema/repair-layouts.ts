import { pgTable, text, integer, jsonb, index, uniqueIndex, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete } from "./_shared";
import { businesses, locations } from "./tenant";
import type { LayoutDesign } from "@/lib/repair-layout";

/**
 * Repair print layouts (modules/repair.md §Print layouts): job cards and stickers the shop arranged itself. The design is checked
 * by lib/repair-layout.ts. `scan` is a picture of the shop's printed form (a shrunk JPEG data URL, so it works offline
 * on a shop PC): a guide in the editor, never printed.
 */
export const repairLayouts = pgTable("repair_layouts", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  kind: text("kind").notNull(),                 // card | sticker
  name: text("name").notNull(),
  design: jsonb("design").notNull().$type<LayoutDesign>(),
  scan: text("scan"),
  version: integer("version").notNull().default(1),
  createdBy: fk("created_by"),
  ...timestamps,
  ...softDelete,
}, (t) => [index("repair_layouts_business_idx").on(t.businessId, t.kind)]);

/** Every save, so an earlier arrangement can be put back. */
export const repairLayoutVersions = pgTable("repair_layout_versions", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  layoutId: fk("layout_id").notNull().references(() => repairLayouts.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  design: jsonb("design").notNull().$type<LayoutDesign>(),
  savedBy: fk("saved_by"),
  savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("repair_layout_versions_layout_idx").on(t.layoutId, t.version)]);

/** Which layout prints: for every branch (location null) or one branch. layout null = the standard one. No row = follow "every branch". */
export const repairLayoutChoices = pgTable("repair_layout_choices", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  kind: text("kind").notNull(),
  locationId: fk("location_id").references(() => locations.id),
  layoutId: fk("layout_id").references(() => repairLayouts.id),
  ...timestamps,
}, (t) => [uniqueIndex("repair_layout_choices_uq").on(t.businessId, t.kind, sql`coalesce(${t.locationId}, 0)`)]);
