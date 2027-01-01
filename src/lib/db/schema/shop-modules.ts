import { pgTable, text, boolean, integer, numeric, jsonb, date, timestamp, uniqueIndex, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money, qty } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { contacts } from "./contacts";
import { products } from "./products";
import { priceGroups } from "./master";
import { documents, documentLines, productSerials } from "./documents";

// docs/25 — the shop-type modules: Repair (modules/repair.md), Used devices (modules/used-devices.md) and Rental
// (modules/rental.md). Their money always lives in ordinary documents: a repair or rental bill is a `sale`
// (sub_type repair / rental), a used-phone buy is a `purchase` (sub_type used_buy).

// ───────────────────────────── Repair ─────────────────────────────
export const REPAIR_STATUSES = ["received", "diagnosing", "waiting_approval", "waiting_parts", "in_progress", "ready", "delivered", "cancelled", "returned_unrepaired"] as const;
export type RepairStatus = (typeof REPAIR_STATUSES)[number];

/** The QC record kept on a repair job (docs/30 §2). */
export type RepairQc = { checks?: Record<string, boolean>; note?: string | null; by?: number; at?: string; signedBy?: number; signedAt?: string };
/** Pickup & drop for a repair job (docs/30 §2): where and when the device is collected / returned, and who rides. */
export type RepairPickup = {
  pickup?: { address?: string | null; at?: string | null; done?: string | null } | null;
  drop?: { address?: string | null; at?: string | null; done?: string | null } | null;
  riderId?: number | null; charge?: string | null; note?: string | null;
};

// ── Repair prices (modules/repair.md §Repair prices): what a shop charges per model. Repair's own brands and models: products
// keep theirs (`brands`). A category is an item type of Settings › Repair (its key, as in repair_jobs.device_type).
// `seedKey`: the name came from the ready-made list. Kept when the row is renamed or removed, so the list never brings it back.
const live = sql`deleted_at is null`;
export const repairBrands = pgTable("repair_brands", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  seedKey: text("seed_key"),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("repair_brands_name_uq").on(t.businessId, sql`lower(${t.name})`).where(live), uniqueIndex("repair_brands_seed_uq").on(t.businessId, t.seedKey)]);

export const repairModels = pgTable("repair_models", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  brandId: fk("brand_id").notNull().references(() => repairBrands.id),
  category: text("category").notNull(),
  name: text("name").notNull(),
  seedKey: text("seed_key"),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("repair_models_name_uq").on(t.brandId, t.category, sql`lower(${t.name})`).where(live), uniqueIndex("repair_models_seed_uq").on(t.businessId, t.seedKey), index("repair_models_list_idx").on(t.businessId, t.category)]);

/**
 * Labour, Display change…: an issue and its charge, the price columns. `onNewJobs` = on every new job; the others come on
 * a job when their issue is picked. `usedFor`: the item types it belongs to (their keys); null = every item.
 */
export const repairChargeTypes = pgTable("repair_charge_types", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  onNewJobs: boolean("on_new_jobs").notNull().default(true),
  usedFor: text("used_for").array(),
  ...timestamps, ...softDelete,
}, (t) => [uniqueIndex("repair_charge_types_name_uq").on(t.businessId, sql`lower(${t.name})`).where(live)]);

/** What a charge costs where the model has no price of its own, per price group (none = Normal). Cleared like repair_model_charges. */
export const repairChargeDefaults = pgTable("repair_charge_defaults", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  chargeTypeId: fk("charge_type_id").notNull().references(() => repairChargeTypes.id),
  priceGroupId: fk("price_group_id").references(() => priceGroups.id),
  amount: numeric("amount", money),
  ...timestamps,
}, (t) => [uniqueIndex("repair_charge_defaults_uq").on(t.chargeTypeId, sql`coalesce(${t.priceGroupId}, 0)`), index("repair_charge_defaults_business_idx").on(t.businessId)]);

/** One price, tax included. No price group = the Normal price. A cleared price keeps its row with no amount, so clearing syncs. */
export const repairModelCharges = pgTable("repair_model_charges", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  modelId: fk("model_id").notNull().references(() => repairModels.id),
  chargeTypeId: fk("charge_type_id").notNull().references(() => repairChargeTypes.id),
  priceGroupId: fk("price_group_id").references(() => priceGroups.id),
  amount: numeric("amount", money),
  ...timestamps,
}, (t) => [uniqueIndex("repair_model_charges_uq").on(t.modelId, t.chargeTypeId, sql`coalesce(${t.priceGroupId}, 0)`), index("repair_model_charges_business_idx").on(t.businessId)]);

export const repairJobs = pgTable("repair_jobs", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  jobNo: text("job_no").notNull(),
  batchNo: text("batch_no"),                               // devices handed in together share it
  contactId: fk("contact_id").notNull().references(() => contacts.id),
  isInternal: boolean("is_internal").notNull().default(false),   // refurbish job for the shop's own (used) phone
  productId: fk("product_id").references(() => products.id),
  serialId: fk("serial_id").references(() => productSerials.id),
  imei: text("imei"), imei2: text("imei_2"), brand: text("brand"), model: text("model"), colour: text("colour"),
  problems: text("problems").array().notNull().default(sql`'{}'::text[]`),
  description: text("description"),
  accessoriesIn: text("accessories_in").array().notNull().default(sql`'{}'::text[]`),
  risks: text("risks").array().notNull().default(sql`'{}'::text[]`),
  condition: jsonb("condition").$type<Record<string, boolean | null>>().notNull().default(sql`'{}'::jsonb`),
  lockType: text("lock_type").notNull().default("none"),   // none | pin | password | pattern
  lockSecret: text("lock_secret"),                         // encrypted (lib/crypto); never selected by list queries
  estimate: numeric("estimate", money),
  promisedAt: timestamp("promised_at", { withTimezone: true }),
  technicianId: fk("technician_id").references(() => users.id),
  status: text("status").notNull().default("received").$type<RepairStatus>(),
  readyAt: timestamp("ready_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  deliveredBy: fk("delivered_by").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  approvedBy: fk("approved_by").references(() => users.id),
  cancelReason: text("cancel_reason"),
  warrantyUntil: date("warranty_until", { mode: "string" }),
  isWarranty: boolean("is_warranty").notNull().default(false),
  reopenedFromJobId: fk("reopened_from_job_id"),
  saleDocumentId: fk("sale_document_id").references(() => documents.id),
  publicToken: text("public_token").notNull(),
  notes: text("notes"),                                    // staff only, never on the tracking page
  /** the job number of the company the repair is done for (Samsung job card ref.); its name is Settings › Repair `refLabel` */
  refNo: text("ref_no"),
  /** job-level discount, carried onto the bill as its header discount (repair.discount) */
  discountType: text("discount_type"),                     // fixed | percentage | null
  discountValue: numeric("discount_value", money).notNull().default("0"),
  /** the customer opted in to WhatsApp status updates at intake; auto-messages go only to these jobs */
  waUpdates: boolean("wa_updates").notNull().default(true),
  /** warranty the customer says the device has, typed in at intake (not our own sale / repair warranty) */
  intakeWarranty: boolean("intake_warranty").notNull().default(false),
  intakeWarrantyNote: text("intake_warranty_note"),
  intakeWarrantyUntil: date("intake_warranty_until", { mode: "string" }),
  /** what the repair warranty covers, written at Deliver (printed on the receipt, shown on the tracking page) */
  warrantyNote: text("warranty_note"),
  /** a warranty job (`isWarranty`): which rule prices it — a repair that came back, or a phone we sold under product warranty */
  warrantyKind: text("warranty_kind").$type<"repair" | "product" | null>(),
  /** was the fault fixed? null until the job is ready / closed; false = needs follow-up */
  isResolved: boolean("is_resolved"),
  // ── docs/30 §2 (round 4) ──
  /** item type key (phone, laptop, vehicle, appliance…): picks the fields, the chips and the QC list */
  deviceType: text("device_type").notNull().default("phone"),
  /** the item type's extra fields: kilometres, fuel level, engine no. … (Settings › Repair › Items; lib/services/repair-items.ts) */
  itemDetails: jsonb("item_details").$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
  /** what the customer did not hand in (back cover, SIM tray…) — printed on the job card */
  missingItems: text("missing_items").array().notNull().default(sql`'{}'::text[]`),
  priority: text("priority").notNull().default("normal").$type<"normal" | "urgent" | "express">(),
  /** the staff member who brought the job in and earns commission on it — copied to its bill (documents.commission_agent_id) */
  commissionAgentId: fk("commission_agent_id").references(() => users.id),
  /** QC checklist before Ready: { checks, note, by, at, signedBy, signedAt } */
  qc: jsonb("qc").$type<RepairQc>().notNull().default(sql`'{}'::jsonb`),
  /** pickup & drop: { pickup, drop, riderId, charge, note } — empty when the customer walks in */
  pickup: jsonb("pickup").$type<RepairPickup>().notNull().default(sql`'{}'::jsonb`),
  createdBy: fk("created_by").notNull().references(() => users.id),
  ...timestamps,
  ...softDelete,
}, (t) => [
  uniqueIndex("repair_jobs_no_uq").on(t.businessId, t.jobNo),
  uniqueIndex("repair_jobs_token_uq").on(t.publicToken),
  index("repair_jobs_open_idx").on(t.businessId, t.locationId, t.status).where(sql`deleted_at is null`),
  index("repair_jobs_imei_idx").on(t.businessId, t.imei),
  index("repair_jobs_tech_idx").on(t.businessId, t.technicianId, t.status),
  check("repair_status_chk", sql`status in ('received','diagnosing','waiting_approval','waiting_parts','in_progress','ready','delivered','cancelled','returned_unrepaired')`),
  check("repair_lock_chk", sql`lock_type in ('none','pin','password','pattern')`),
  check("repair_discount_chk", sql`discount_type is null or discount_type in ('fixed','percentage')`),
  check("repair_warranty_kind_chk", sql`warranty_kind is null or warranty_kind in ('repair','product')`),
  check("repair_priority_chk", sql`priority in ('normal','urgent','express')`),
  index("repair_jobs_reopened_idx").on(t.reopenedFromJobId).where(sql`reopened_from_job_id is not null`),
  index("repair_jobs_warranty_idx").on(t.businessId, t.warrantyUntil).where(sql`deleted_at is null and warranty_until is not null`),
]);

export const repairStatusEvents = pgTable("repair_status_events", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  jobId: fk("job_id").notNull().references(() => repairJobs.id, { onDelete: "cascade" }),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  note: text("note"),
  userId: fk("user_id").references(() => users.id),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("repair_status_events_job_idx").on(t.jobId, t.at)]);

/**
 * "Outside part" lines on a repair job bill (a part bought from another shop for this job): no stock moves, the line is
 * a non-stock line on the bill (like labour), and its purchase cost lives here for the repair profit report. One row per
 * bill line; the draft bill's lines are rewritten on every save, so repair.ts writes the rows again after each save.
 */
export const repairLineCosts = pgTable("repair_line_costs", {
  documentLineId: fk("document_line_id").primaryKey().references(() => documentLines.id, { onDelete: "cascade" }),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  jobId: fk("job_id").notNull().references(() => repairJobs.id, { onDelete: "cascade" }),
  unitCost: numeric("unit_cost", money).notNull(),          // per unit, what the shop paid
}, (t) => [index("repair_line_costs_job_idx").on(t.businessId, t.jobId)]);

/**
 * Part-level warranty on a repair job bill line (a battery 6 months, a display 3): the days ride with the line like
 * `repair_line_costs` (written again after every save of the draft); `warranty_until` is set when the job is delivered.
 */
export const repairLineWarranties = pgTable("repair_line_warranties", {
  documentLineId: fk("document_line_id").primaryKey().references(() => documentLines.id, { onDelete: "cascade" }),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  jobId: fk("job_id").notNull().references(() => repairJobs.id, { onDelete: "cascade" }),
  warrantyDays: integer("warranty_days").notNull(),
  warrantyUntil: date("warranty_until", { mode: "string" }),
}, (t) => [index("repair_line_warranties_job_idx").on(t.businessId, t.jobId)]);

/**
 * A repair warranty claimed by the customer: one row each time, on the delivered job whose warranty was used. Fixed on
 * the spot (`work_done`) or kept for repair (`new_job_id`, a warranty job). A job that "came back" under warranty without a
 * row here is a claim too: read both through services/repair-claims.ts.
 */
export const repairWarrantyClaims = pgTable("repair_warranty_claims", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  jobId: fk("job_id").notNull().references(() => repairJobs.id, { onDelete: "cascade" }),
  claimedOn: date("claimed_on", { mode: "string" }).notNull(),
  problem: text("problem").notNull(),
  workDone: text("work_done"),
  newJobId: fk("new_job_id").references(() => repairJobs.id),
  createdBy: fk("created_by").notNull().references(() => users.id),
  ...timestamps,
  ...softDelete,
}, (t) => [
  index("repair_warranty_claims_job_idx").on(t.businessId, t.jobId),
  index("repair_warranty_claims_new_job_idx").on(t.newJobId).where(sql`new_job_id is not null`),
]);

/** Technician time on a job (docs/30 §2): one row per start → stop; `ended_at` null while the clock runs. */
export const repairTimeLogs = pgTable("repair_time_logs", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  jobId: fk("job_id").notNull().references(() => repairJobs.id, { onDelete: "cascade" }),
  userId: fk("user_id").notNull().references(() => users.id),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  note: text("note"),
}, (t) => [
  index("repair_time_logs_job_idx").on(t.businessId, t.jobId),
  uniqueIndex("repair_time_logs_running_uq").on(t.businessId, t.userId).where(sql`ended_at is null`),
]);

export const PART_REQUEST_STATUSES = ["requested", "ordered", "arrived", "cancelled"] as const;
export type PartRequestStatus = (typeof PART_REQUEST_STATUSES)[number];
/** Parts to order for a job (docs/30 §2): asking puts the job in Waiting for parts; the last one arriving sends it back to work. */
export const repairPartRequests = pgTable("repair_part_requests", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  jobId: fk("job_id").notNull().references(() => repairJobs.id, { onDelete: "cascade" }),
  productId: fk("product_id").references(() => products.id),
  name: text("name").notNull(),
  quantity: integer("quantity").notNull().default(1),
  supplier: text("supplier"),
  note: text("note"),
  status: text("status").notNull().default("requested").$type<PartRequestStatus>(),
  requestedBy: fk("requested_by").notNull().references(() => users.id),
  orderedAt: timestamp("ordered_at", { withTimezone: true }),
  arrivedAt: timestamp("arrived_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("repair_part_requests_job_idx").on(t.businessId, t.jobId),
  index("repair_part_requests_open_idx").on(t.businessId, t.status),
  check("repair_part_request_status_chk", sql`status in ('requested','ordered','arrived','cancelled')`),
  check("repair_part_request_qty_chk", sql`quantity > 0`),
]);

// ───────────────────────────── Used devices ─────────────────────────────
export type DeviceChecks = { wiped?: { by: number; at: string }; stolenChecked?: { by: number; at: string; note?: string | null } };
export const usedDeviceDetails = pgTable("used_device_details", {
  serialId: fk("serial_id").primaryKey().references(() => productSerials.id),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  purchaseDocumentId: fk("purchase_document_id").notNull().references(() => documents.id),
  sellerContactId: fk("seller_contact_id").notNull().references(() => contacts.id),
  /** Settings › Used devices › Device types key (phone, laptop, camera…) */
  deviceType: text("device_type").notNull().default("phone"),
  model: text("model"), storage: text("storage"), ram: text("ram"), colour: text("colour"),
  /** the type's other spec boxes (processor, screen size, shutter count…) */
  specs: jsonb("specs").$type<Record<string, string | number>>().notNull().default(sql`'{}'::jsonb`),
  /** checks before paying: { wiped: { by, at }, stolenChecked: { by, at, note } } */
  checks: jsonb("checks").$type<DeviceChecks>().notNull().default(sql`'{}'::jsonb`),
  batteryHealth: integer("battery_health"),
  included: text("included").array().notNull().default(sql`'{}'::text[]`),
  condition: jsonb("condition").$type<Record<string, boolean | null>>().notNull().default(sql`'{}'::jsonb`),
  conditionScore: integer("condition_score"),
  grade: text("grade"),                                    // A | B | C | D
  remarks: text("remarks"),
  buyPrice: numeric("buy_price", money).notNull(),         // paid to the seller (margin-scheme base)
  refurbishCost: numeric("refurbish_cost", money).notNull().default("0"),
  askingPrice: numeric("asking_price", money),
  minPrice: numeric("min_price", money),
  listed: boolean("listed").notNull().default(true),
  idProofType: text("id_proof_type"), idProofNumber: text("id_proof_number"),
  declarationAccepted: boolean("declaration_accepted").notNull().default(false),
  createdBy: fk("created_by").notNull().references(() => users.id),
  ...timestamps,
}, (t) => [index("used_device_details_listed_idx").on(t.businessId, t.listed), index("used_device_details_type_idx").on(t.businessId, t.deviceType)]);

// ───────────────────────────── Rental ─────────────────────────────
export const RENTAL_TIERS = { hour: 1, half_day: 12, day: 24, week: 168, fortnight: 360, month: 720 } as const;

export const rentalRates = pgTable("rental_rates", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  productId: fk("product_id").notNull().references(() => products.id),
  tier: text("tier").notNull(),                            // hour | half_day | day | week | fortnight | month | custom
  hours: integer("hours").notNull(),
  price: numeric("price", money).notNull(),
  insurancePrice: numeric("insurance_price", money),
  isActive: boolean("is_active").notNull().default(true),
}, (t) => [uniqueIndex("rental_rates_uq").on(t.businessId, t.productId, t.tier, t.hours)]);

export const RENTAL_STATUSES = ["draft", "confirmed", "out", "returned", "closed", "cancelled"] as const;
export type RentalStatus = (typeof RENTAL_STATUSES)[number];

export const rentalOrders = pgTable("rental_orders", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),   // the fleet location the units come from
  rentNo: text("rent_no").notNull(),
  contactId: fk("contact_id").notNull().references(() => contacts.id),
  status: text("status").notNull().default("draft").$type<RentalStatus>(),
  startAt: timestamp("start_at", { withTimezone: true }).notNull(),
  endAt: timestamp("end_at", { withTimezone: true }).notNull(),
  delivery: jsonb("delivery").$type<{ required?: boolean; address?: string; charge?: number; pickupCharge?: number; at?: string | null; pickupAt?: string | null; taxCategoryId?: number | null; taxInclusive?: boolean }>(),
  depositRequired: numeric("deposit_required", money).notNull().default("0"),
  discountType: text("discount_type"), discountValue: numeric("discount_value", money).notNull().default("0"),
  notes: text("notes"),
  saleDocumentId: fk("sale_document_id").references(() => documents.id),
  publicToken: text("public_token").notNull(),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  handedOverAt: timestamp("handed_over_at", { withTimezone: true }),
  returnedAt: timestamp("returned_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelReason: text("cancel_reason"),
  /** interim bills (long rentals): rent is billed up to here; the draft bill carries the rest */
  billedUntil: timestamp("billed_until", { withTimezone: true }),
  /** the customer accepted the quote on the public page (/r/[token]) — staff still Confirm */
  quoteAcceptedAt: timestamp("quote_accepted_at", { withTimezone: true }),
  quoteAcceptedName: text("quote_accepted_name"),
  /** the staff member who earns commission on this rental — copied to its bills (documents.commission_agent_id) */
  commissionAgentId: fk("commission_agent_id").references(() => users.id),
  /** insurance terms written for this one rental (null = the item's / the shop's terms) */
  insuranceTerms: text("insurance_terms"),
  createdBy: fk("created_by").notNull().references(() => users.id),
  ...timestamps,
}, (t) => [
  uniqueIndex("rental_orders_no_uq").on(t.businessId, t.rentNo),
  uniqueIndex("rental_orders_token_uq").on(t.publicToken),
  index("rental_orders_status_idx").on(t.businessId, t.status),
  check("rental_dates_chk", sql`end_at > start_at`),
  check("rental_status_chk", sql`status in ('draft','confirmed','out','returned','closed','cancelled')`),
]);

export type RentalBreakdown = Array<{ tier: string; hours: number; units: number; unitPrice: string; amount: string }>;
export const rentalLines = pgTable("rental_lines", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  rentalId: fk("rental_id").notNull().references(() => rentalOrders.id, { onDelete: "cascade" }),
  productId: fk("product_id").notNull().references(() => products.id),
  qty: numeric("qty", qty).notNull(),
  serialId: fk("serial_id").references(() => productSerials.id),   // unit-tracked: pinned unit (one per line)
  startAt: timestamp("start_at", { withTimezone: true }).notNull(),
  endAt: timestamp("end_at", { withTimezone: true }).notNull(),
  pricingBreakdown: jsonb("pricing_breakdown").$type<RentalBreakdown>().notNull(),
  rentAmount: numeric("rent_amount", money).notNull(),
  insurance: boolean("insurance").notNull().default(false),
  insuranceAmount: numeric("insurance_amount", money).notNull().default("0"),
  priceOverride: numeric("price_override", money), overrideReason: text("override_reason"),
  depositAmount: numeric("deposit_amount", money).notNull().default("0"),
  lateFee: numeric("late_fee", money).notNull().default("0"),
  damageCharge: numeric("damage_charge", money).notNull().default("0"),
  /** already billed on interim bills (rent / insurance); the draft bill carries the rest */
  billedRent: numeric("billed_rent", money).notNull().default("0"),
  billedInsurance: numeric("billed_insurance", money).notNull().default("0"),
  /** how the rent was priced: auto (cheapest cover, follows the dates) | forced (one tier, follows the dates) | manual (typed
   *  breakdown, kept) | same_tier (extended by repeating its tier, kept) — rental.edit_price for forced / manual */
  pricingMode: text("pricing_mode").notNull().default("auto"),
  /** the item's insurance terms when insurance was taken (snapshot for the agreement) */
  insuranceTerms: text("insurance_terms"),
});

export const rentalBookings = pgTable("rental_bookings", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  rentalId: fk("rental_id").notNull().references(() => rentalOrders.id),
  rentalLineId: fk("rental_line_id").notNull().references(() => rentalLines.id, { onDelete: "cascade" }),
  productId: fk("product_id").notNull().references(() => products.id),
  serialId: fk("serial_id").references(() => productSerials.id),   // null for bulk
  qty: numeric("qty", qty).notNull().default("1"),
  startAt: timestamp("start_at", { withTimezone: true }).notNull(),
  endAt: timestamp("end_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("held"),        // held | out | returned | cancelled | swapped
  handedOverAt: timestamp("handed_over_at", { withTimezone: true }),
  returnedAt: timestamp("returned_at", { withTimezone: true }),
  returnCondition: text("return_condition"),               // good | damaged | lost
  lateFee: numeric("late_fee", money).notNull().default("0"),
  lateFeeWaivedBy: fk("late_fee_waived_by").references(() => users.id),
  /** swap: the booking that replaced this one */
  swappedToBookingId: fk("swapped_to_booking_id"),
  /** bulk: qty written off at take back (damaged / lost) */
  badQty: numeric("bad_qty", qty).notNull().default("0"),
  note: text("note"),
}, (t) => [
  index("rental_bookings_serial_idx").on(t.serialId, t.startAt).where(sql`status in ('held','out')`),
  index("rental_bookings_product_idx").on(t.businessId, t.productId, t.startAt).where(sql`status in ('held','out')`),
  check("rental_booking_status_chk", sql`status in ('held','out','returned','cancelled','swapped')`),
]);

export const rentalEvents = pgTable("rental_events", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  rentalId: fk("rental_id").notNull().references(() => rentalOrders.id, { onDelete: "cascade" }),
  event: text("event").notNull(),                          // confirmed | handed_over | extended | returned | settled | cancelled | …
  note: text("note"),
  amount: numeric("amount", money),
  userId: fk("user_id").references(() => users.id),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("rental_events_rental_idx").on(t.rentalId, t.at)]);

// ── Used devices extras ──
/**
 * GST margin scheme (CGST rule 32(5), modules/used-devices.md §Tax): one row per sale line that sold a margin-scheme
 * phone. The line itself keeps price − tax as `unit_price_exc` (so profit stays right); this row holds the margin and
 * the taxable value actually charged, which the invoice, the GST reports and the used-device reports read.
 * Per unit amounts, in the line's price mode.
 */
export const usedMarginLines = pgTable("used_margin_lines", {
  documentLineId: fk("document_line_id").primaryKey().references(() => documentLines.id, { onDelete: "cascade" }),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  documentId: fk("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  serialId: fk("serial_id").references(() => productSerials.id),
  buyPrice: numeric("buy_price", money).notNull(),          // used_device_details.buy_price at the sale (refurbish is not in it)
  salePrice: numeric("sale_price", money).notNull(),        // unit price after the line discount, in the line's price mode
  margin: numeric("margin", money).notNull(),               // max(0, sale − buy)
  taxable: numeric("taxable", money).notNull(),             // taxable value per unit (= unit_price_exc − the untaxed buy part)
  tax: numeric("tax", money).notNull(),                     // tax per unit (= the line's unit_tax)
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("used_margin_lines_doc_idx").on(t.businessId, t.documentId)]);

// ── Rental extras ──
// Add-ons, maintenance holds and interim bills (modules/rental.md §Add-on, §Maintenance holds, §Long rentals).
export const RENTAL_ADDON_PRICING = ["free", "flat", "tier"] as const;
export const rentalAddons = pgTable("rental_addons", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  productId: fk("product_id").references(() => products.id),       // null = offered on any rental
  name: text("name").notNull(),
  description: text("description"),
  pricing: text("pricing").notNull().default("flat"),              // free | flat | tier
  flatPrice: numeric("flat_price", money),
  tierPrices: jsonb("tier_prices").$type<Record<string, number>>(), // {"day": 50, "week": 250}
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  ...timestamps,
}, (t) => [
  index("rental_addons_biz_idx").on(t.businessId, t.productId),
  check("rental_addon_pricing_chk", sql`pricing in ('free','flat','tier')`),
]);

/** Add-ons (and their return checklist) on one rental. Priced by the server; re-priced when the dates change. */
export const rentalOrderAddons = pgTable("rental_order_addons", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  rentalId: fk("rental_id").notNull().references(() => rentalOrders.id, { onDelete: "cascade" }),
  addonId: fk("addon_id").references(() => rentalAddons.id),
  productId: fk("product_id").references(() => products.id),       // the rented item it goes with (tax + tier), null = the whole order
  name: text("name").notNull(),
  pricing: text("pricing").notNull(),
  unitPrice: numeric("unit_price", money).notNull(),
  qty: numeric("qty", qty).notNull(),
  amount: numeric("amount", money).notNull(),
  qtyReturned: numeric("qty_returned", qty),
  returnCondition: text("return_condition"),                       // good | damaged | missing
  charge: numeric("charge", money).notNull().default("0"),         // missing / damaged charge on the bill
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("rental_order_addons_rental_idx").on(t.rentalId)]);

/** A unit blocked for a time range (maintenance; later quotations / sales orders). Not bookable while it overlaps. */
export const serialHolds = pgTable("serial_holds", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  serialId: fk("serial_id").notNull().references(() => productSerials.id),
  kind: text("kind").notNull().default("maintenance"),            // maintenance | quotation | sales_order
  startAt: timestamp("start_at", { withTimezone: true }).notNull(),
  endAt: timestamp("end_at", { withTimezone: true }),              // null = until released
  reason: text("reason"),
  releasedAt: timestamp("released_at", { withTimezone: true }),
  releasedBy: fk("released_by").references(() => users.id),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("serial_holds_serial_idx").on(t.serialId, t.startAt).where(sql`released_at is null`)]);

/** Interim bills of a long rental: each is a final `sale` (sub_type rental) for the rent of one elapsed period. */
export const rentalInterimBills = pgTable("rental_interim_bills", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  rentalId: fk("rental_id").notNull().references(() => rentalOrders.id, { onDelete: "cascade" }),
  documentId: fk("document_id").notNull().references(() => documents.id),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  amount: numeric("amount", money).notNull(),
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("rental_interim_bills_rental_idx").on(t.rentalId)]);
