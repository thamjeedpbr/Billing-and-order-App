import { pgTable, text, boolean, integer, numeric, jsonb, date, timestamp, uuid, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money, qty } from "./_shared";
import { businesses } from "./tenant";
import { categories } from "./master";
import { products } from "./products";
import { contacts } from "./contacts";

// docs/27 — Online store (optional module `ecommerce`) and the public Store API.
//
// The listings and banners live in the business's own database and sync down to its PCs like any other row (PCs show
// them, the website edits them). Images are storage keys in the private `products` bucket under
// `<business_id>/store/…`; the Store API serves them (`/api/store/v1/images/<key>`).

/** A category shown in the online store, with its own picture and order. One per category. */
export const ecomCategoryListings = pgTable("ecom_category_listings", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  categoryId: fk("category_id").notNull().references(() => categories.id),
  isVisible: boolean("is_visible").notNull().default(true),
  imageKey: text("image_key"),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
}, (t) => [uniqueIndex("ecom_category_listings_uq").on(t.businessId, t.categoryId)]);

/**
 * A product sold online. Title / description fall back to the product's own; the offer is a fixed price (products with
 * one variation) or a % off (any product), live between its dates (in the business's time zone, both days included).
 */
export const ecomProductListings = pgTable("ecom_product_listings", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  productId: fk("product_id").notNull().references(() => products.id),
  isVisible: boolean("is_visible").notNull().default(true),
  title: text("title"),
  description: text("description"),
  /** storage keys, first = main picture (at most 8) */
  imageKeys: jsonb("image_keys").notNull().default(sql`'[]'::jsonb`).$type<string[]>(),
  offerKind: text("offer_kind").$type<"price" | "percent">(),
  offerValue: numeric("offer_value", money),
  offerFrom: date("offer_from", { mode: "string" }),
  offerTo: date("offer_to", { mode: "string" }),
  isFeatured: boolean("is_featured").notNull().default(false),
  maxQty: numeric("max_qty", qty),
  /** made to order: shown as available whatever the stock says */
  alwaysAvailable: boolean("always_available").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
}, (t) => [
  uniqueIndex("ecom_product_listings_uq").on(t.businessId, t.productId),
  index("ecom_product_listings_visible_idx").on(t.businessId, t.isVisible),
]);

/** The sliders at the top of the shop front. */
export const ecomBanners = pgTable("ecom_banners", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  imageKey: text("image_key").notNull(),
  title: text("title"),
  subtitle: text("subtitle"),
  /** what a tap opens: nothing, a category, a product or a web address */
  linkType: text("link_type").notNull().default("none").$type<"none" | "category" | "product" | "url">(),
  linkRef: text("link_ref"),
  startsOn: date("starts_on", { mode: "string" }),
  endsOn: date("ends_on", { mode: "string" }),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  ...timestamps, ...softDelete,
}, (t) => [index("ecom_banners_business_idx").on(t.businessId, t.isActive)]);

// Control database only: a store key is looked up before we know which business's database to open (the same reason
// as ai_connections). Never synced to PCs.

/** A key a shop front (website / app) sends as `X-Store-Key`. Public by design — it ships inside the front end. */
export const storeApiKeys = pgTable("store_api_keys", {
  id: id(),
  publicId: uuid("public_id").notNull().defaultRandom(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  channel: text("channel").notNull().$type<"website" | "android" | "ios" | "other">(),
  mode: text("mode").notNull().$type<"test" | "live">(),
  /** first characters, to tell keys apart on screen */
  keyPrefix: text("key_prefix").notNull(),
  /** sha256 of the key */
  keyHash: text("key_hash").notNull(),
  /** exact origins (scheme://host[:port]) a browser may call from; empty = apps only */
  allowedOrigins: jsonb("allowed_origins").notNull().default(sql`'[]'::jsonb`).$type<string[]>(),
  createdBy: fk("created_by"),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  callsCount: integer("calls_count").notNull().default(0),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: fk("revoked_by"),
  ...timestamps,
}, (t) => [
  uniqueIndex("store_api_keys_hash_uq").on(t.keyHash),
  uniqueIndex("store_api_keys_public_uq").on(t.publicId),
  index("store_api_keys_business_idx").on(t.businessId),
]);

/** Calls that were refused or failed (status ≥ 400), so the API keys screen can show a developer what went wrong. */
export const storeApiErrors = pgTable("store_api_errors", {
  id: id(),
  keyId: fk("key_id").references(() => storeApiKeys.id),
  businessId: fk("business_id"),
  method: text("method").notNull(),
  path: text("path").notNull(),
  status: integer("status").notNull(),
  code: text("code").notNull(),
  origin: text("origin"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("store_api_errors_key_idx").on(t.keyId, t.createdAt)]);

// docs/27 §6 — customer sign-in on the shop front.

/**
 * A signed-in shop-front customer (business database, never synced: LOCAL_TABLES). The app holds `bo_ct_…` as a bearer
 * token; only its SHA-256 is kept. A token works only with keys of the mode it was made with (test / live).
 */
export const ecomCustomerSessions = pgTable("ecom_customer_sessions", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  contactId: fk("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  mode: text("mode").notNull().$type<"test" | "live">(),
  /** the store key it signed in with (control database; no foreign key) */
  keyId: fk("key_id"),
  channel: text("channel"),
  device: text("device"),
  ip: text("ip"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("ecom_customer_sessions_hash_uq").on(t.tokenHash),
  index("ecom_customer_sessions_contact_idx").on(t.contactId),
]);

/**
 * One sign-in code sent (or, for a test key, shown) to a phone. Control database only: Meta's delivery webhook carries
 * just the message id, before any business database is known. Phone and code are kept as hashes. Pruned daily.
 */
export const ecomOtpRequests = pgTable("ecom_otp_requests", {
  id: id(),
  businessId: fk("business_id").notNull(),
  keyId: fk("key_id"),
  mode: text("mode").notNull().$type<"test" | "live">(),
  phoneHash: text("phone_hash").notNull(),
  codeHash: text("code_hash").notNull(),
  attempts: integer("attempts").notNull().default(0),
  /** sent → used; failed = WhatsApp couldn't deliver it (no WhatsApp on the number); test = shown to a test key */
  status: text("status").notNull().$type<"sent" | "test" | "failed" | "used">(),
  failedReason: text("failed_reason"),
  waMessageId: text("wa_message_id"),
  ip: text("ip"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("ecom_otp_requests_phone_idx").on(t.businessId, t.phoneHash, t.createdAt),
  index("ecom_otp_requests_business_idx").on(t.businessId, t.createdAt),
  index("ecom_otp_requests_ip_idx").on(t.ip, t.createdAt),
  index("ecom_otp_requests_wa_idx").on(t.waMessageId),
]);
