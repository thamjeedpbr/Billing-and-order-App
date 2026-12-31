import { pgTable, text, boolean, integer, jsonb, date, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps } from "./_shared";
import { businesses } from "./tenant";
import { users } from "./auth";
import { categories } from "./master";
import { products } from "./products";
import type { CleanDesign } from "@/lib/qr-menu/design";

// docs/41 — QR menu (optional module `qr_menu`): the public menu guests open by scanning a table's code. The codes
// themselves are on `tables_` (kitchen.ts). The page's order, look and colours are in businesses.settings.qrMenu
// (lib/qr-menu/rules.ts). Everything here syncs to PCs like any other row; pictures are storage keys under
// `<business_id>/store/qrmenu/…` (lib/store/images.ts).

/** A product on the public menu. No row, or not visible = guests never see it. */
export const qrMenuItems = pgTable("qr_menu_items", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  productId: fk("product_id").notNull().references(() => products.id),
  isVisible: boolean("is_visible").notNull().default(true),
  /** the menu's own name / description / picture; empty = the product's */
  title: text("title"),
  description: text("description"),
  imageKey: text("image_key"),
  sortOrder: integer("sort_order").notNull().default(0),
  isPopular: boolean("is_popular").notNull().default(false),
  /** sold out on this day only (the business's own day): back on the menu by itself the next day */
  soldOutOn: date("sold_out_on", { mode: "string" }),
  /** choices (Half, Full…) guests don't see */
  hiddenVariationIds: jsonb("hidden_variation_ids").notNull().default(sql`'[]'::jsonb`).$type<number[]>(),
  /** choices sold out on a day, like soldOutOn */
  soldOutVariations: jsonb("sold_out_variations").notNull().default(sql`'[]'::jsonb`).$type<Array<{ id: number; on: string }>>(),
  ...timestamps,
}, (t) => [uniqueIndex("qr_menu_items_uq").on(t.businessId, t.productId), index("qr_menu_items_visible_idx").on(t.businessId, t.isVisible)]);

/** A category's name, order and on / off on the public menu. No row = shown, after the arranged ones. */
export const qrMenuCategories = pgTable("qr_menu_categories", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  categoryId: fk("category_id").notNull().references(() => categories.id),
  isVisible: boolean("is_visible").notNull().default(true),
  title: text("title"),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
}, (t) => [uniqueIndex("qr_menu_categories_uq").on(t.businessId, t.categoryId)]);

/** The offers slider's pictures, and the still banner. */
export const qrMenuSlides = pgTable("qr_menu_slides", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  kind: text("kind").notNull().default("slide").$type<"slide" | "banner">(),
  imageKey: text("image_key"),
  title: text("title"),
  subtitle: text("subtitle"),
  linkType: text("link_type").notNull().default("none").$type<"none" | "category" | "product">(),
  linkRef: text("link_ref"),
  startsOn: date("starts_on", { mode: "string" }),
  endsOn: date("ends_on", { mode: "string" }),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
}, (t) => [index("qr_menu_slides_business_idx").on(t.businessId, t.isActive)]);

/** Pasted designs (docs/42): what was pasted, and what is left of it after cleaning. Only `clean` is ever shown. */
export const qrMenuDesigns = pgTable("qr_menu_designs", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  /** the guide's contract version the design was written for */
  version: integer("version").notNull().default(1),
  source: text("source").notNull(),
  clean: jsonb("clean").notNull().$type<CleanDesign>(),
  isLive: boolean("is_live").notNull().default(false),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
}, (t) => [index("qr_menu_designs_business_idx").on(t.businessId, t.isLive)]);
