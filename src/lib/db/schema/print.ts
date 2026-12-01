import { pgTable, text, boolean, integer, smallint, jsonb, uniqueIndex, index, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete } from "./_shared";
import { businesses, locations } from "./tenant";
import type { TemplateOverrides } from "@/lib/print/settings";

/**
 * Print templates (docs/33 §4.2). A company's copy of a built-in (`base_key`, components/print/templates) with the
 * settings it changed (lib/print/settings.ts TemplateOverrides); every save is a new version, and a bill prints with
 * the version it was issued under (documents.meta.print).
 */
export const printTemplates = pgTable("print_templates", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  baseKey: text("base_key").notNull(),          // 'a4.saudi' — the built-in it renders with
  name: text("name").notNull(),
  settings: jsonb("settings").notNull().default(sql`'{}'::jsonb`).$type<TemplateOverrides>(),
  version: integer("version").notNull().default(1),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: fk("created_by"),
  ...timestamps,
  ...softDelete,
}, (t) => [
  index("print_templates_business_idx").on(t.businessId),
  uniqueIndex("print_templates_name_uq").on(t.businessId, sql`lower(${t.name})`).where(sql`deleted_at is null`),
]);

export const printTemplateVersions = pgTable("print_template_versions", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  templateId: fk("template_id").notNull().references(() => printTemplates.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  settings: jsonb("settings").notNull().$type<TemplateOverrides>(),
  savedBy: fk("saved_by"),
  savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("print_template_versions_uq").on(t.templateId, t.version)]);

/** Which template prints a document kind on a paper: per branch (location_id) or for every branch (null). */
export const printAssignments = pgTable("print_assignments", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").references(() => locations.id),
  docKind: text("doc_kind").notNull(),             // lib/print/doc.ts DocKind
  paper: text("paper").notNull(),                  // a4 | thermal
  templateKey: text("template_key"),               // a built-in key …
  templateId: fk("template_id").references(() => printTemplates.id), // … or the company's copy
  copies: smallint("copies").notNull().default(1),
  heading: jsonb("heading").$type<{ en: string; ar?: string } | null>(),
  ...timestamps,
}, (t) => [uniqueIndex("print_assignments_uq").on(t.businessId, sql`coalesce(${t.locationId}, 0)`, t.docKind, t.paper)]);
