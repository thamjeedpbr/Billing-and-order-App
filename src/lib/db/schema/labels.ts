import { pgTable, text, boolean, smallint, numeric, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps } from "./_shared";
import { businesses } from "./tenant";

const mm = { precision: 7, scale: 2 } as const;

/**
 * Barcode label templates (modules/products.md §Labels): the paper (A4 sheet or a label roll), the label size, how
 * many across, and which lines print. One per business is the default. The shape is checked by `lib/labels.ts`.
 */
export const labelTemplates = pgTable("label_templates", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  media: text("media").notNull().default("sheet"),            // sheet | roll
  pageWMm: numeric("page_w_mm", mm).notNull().default("210"),  // sheet: the paper; roll: worked out from the labels
  pageHMm: numeric("page_h_mm", mm).notNull().default("297"),
  labelWMm: numeric("label_w_mm", mm).notNull(),
  labelHMm: numeric("label_h_mm", mm).notNull(),
  across: smallint("across").notNull().default(1),             // labels per row (rolls too: 2-up / 3-up)
  rowsPerPage: smallint("rows_per_page").notNull().default(1), // sheets only
  topMm: numeric("top_mm", mm).notNull().default("0"),
  leftMm: numeric("left_mm", mm).notNull().default("0"),
  colGapMm: numeric("col_gap_mm", mm).notNull().default("0"),
  rowGapMm: numeric("row_gap_mm", mm).notNull().default("0"),
  rollGapMm: numeric("roll_gap_mm", mm).notNull().default("2"), // roll: the gap (or black mark) between labels
  rollMark: text("roll_mark").notNull().default("gap"),        // gap | blackmark | continuous
  barcodeType: text("barcode_type").notNull().default("C128"), // C128 | EAN13 | EAN8 | UPCA | C39 | QR
  showCodeText: boolean("show_code_text").notNull().default(true),
  priceMode: text("price_mode").notNull().default("inc"),      // inc | exc (tax)
  customText: text("custom_text"),
  fields: jsonb("fields").notNull().default(sql`'[]'::jsonb`).$type<Array<{ key: string; on: boolean; size: "S" | "M" | "L"; bold: boolean }>>(),
  ...timestamps,
}, (t) => [
  uniqueIndex("label_templates_name_uq").on(t.businessId, sql`lower(${t.name})`),
  uniqueIndex("label_templates_default_uq").on(t.businessId).where(sql`is_default`),
]);
