import { pgTable, text, boolean, integer, numeric, jsonb, timestamp, smallint, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, softDelete, money, qty } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { products } from "./products";
import { categories, priceGroups } from "./master";
import { documents, documentLines } from "./documents";

export const printers = pgTable("printers", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").references(() => locations.id),
  name: text("name").notNull(),
  connection: text("connection").notNull().default("network"), // network | agent_usb | browser
  ipAddress: text("ip_address"),
  port: integer("port").notNull().default(9100),
  paperWidthMm: smallint("paper_width_mm").notNull().default(80),
  charsPerLine: smallint("chars_per_line").notNull().default(48),
  profile: text("profile").notNull().default("escpos"), // escpos | star | text — or a label printer: tspl | zpl (lib/print/label.ts)
  // label printers only
  dpi: smallint("dpi").notNull().default(203),               // 203 | 300
  darkness: smallint("darkness").notNull().default(8),       // 0–15
  speed: smallint("speed").notNull().default(4),             // inches per second
  offsetXMm: numeric("offset_x_mm", { precision: 6, scale: 2 }).notNull().default("0"),
  offsetYMm: numeric("offset_y_mm", { precision: 6, scale: 2 }).notNull().default("0"),
  labelGapMm: numeric("label_gap_mm", { precision: 6, scale: 2 }), // empty = the label template's gap
  cut: boolean("cut").notNull().default(true),
  buzzer: boolean("buzzer").notNull().default(false),
  printAgentId: fk("print_agent_id"), // forward ref, no .references()
  isActive: boolean("is_active").notNull().default(true),
});

export const kitchenStations = pgTable("kitchen_stations", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  name: text("name").notNull(),
  code: text("code"),
  color: text("color"),
  printerId: fk("printer_id"), // will be altered if we wanted to enforce it, but let's just use fk without ref here or use ref
  hasDisplay: boolean("has_display").notNull().default(true),
  displayPin: text("display_pin"),
  escalationMinutes: integer("escalation_minutes").array().default(sql`'{10,20}'`),
  capacityOpenTickets: integer("capacity_open_tickets"),
  status: text("status").notNull().default("open"), // open | paused | closed
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  ...softDelete,
}, (t) => [
  uniqueIndex("kitchen_stations_name_uq").on(t.businessId, t.locationId, t.name).where(sql`deleted_at is null`)
]);

export const kitchenStationScopes = pgTable("kitchen_station_scopes", {
  id: id(),
  stationId: fk("station_id").notNull().references(() => kitchenStations.id, { onDelete: "cascade" }),
  categoryId: fk("category_id").references(() => categories.id),
  productId: fk("product_id").references(() => products.id),
});

export const printAgents = pgTable("print_agents", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  name: text("name").notNull(),
  apiKeyHash: text("api_key_hash").notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  version: text("version"),
  isActive: boolean("is_active").notNull().default(true),
});

export const printJobs = pgTable("print_jobs", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  printerId: fk("printer_id").notNull().references(() => printers.id),
  kind: text("kind").notNull(), // kot | bill | test | void | label (payload = the printer's own commands, sent as they are)
  payload: text("payload").notNull(),
  previewText: text("preview_text"),
  refTable: text("ref_table"),
  refId: fk("ref_id"),
  status: text("status").notNull().default("queued"), // queued | sent | printed | failed | cancelled
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  printedAt: timestamp("printed_at", { withTimezone: true }),
  claimedAt: timestamp("claimed_at", { withTimezone: true }), // handed to an agent; an unacknowledged claim is re-issued after a timeout
}, (t) => [
  index("print_jobs_printer_status_idx").on(t.printerId, t.status, t.createdAt).where(sql`status in ('queued','failed')`)
]);

export const kitchenTickets = pgTable("kitchen_tickets", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  stationId: fk("station_id").notNull().references(() => kitchenStations.id),
  documentId: fk("document_id").notNull().references(() => documents.id),
  ticketNo: integer("ticket_no").notNull(),
  kind: text("kind").notNull().default("new"), // new | added | void | reprint | moved | time_updated
  movedFromTicketId: fk("moved_from_ticket_id"), // self-reference manually without constraint to avoid issues or use references
  fireAt: timestamp("fire_at", { withTimezone: true }),
  status: text("status").notNull().default("sent"), // sent | preparing | ready | served | voided
  createdBy: fk("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  bumpedAt: timestamp("bumped_at", { withTimezone: true }),
  bumpedBy: text("bumped_by"),
}, (t) => [
  index("kitchen_tickets_station_status_idx").on(t.stationId, t.status).where(sql`status in ('sent','preparing','ready')`),
  index("kitchen_tickets_document_idx").on(t.documentId), // kitchen status roll-up, cancel / complete an order
]);

export const kitchenTicketLines = pgTable("kitchen_ticket_lines", {
  id: id(),
  ticketId: fk("ticket_id").notNull().references(() => kitchenTickets.id, { onDelete: "cascade" }),
  documentLineId: fk("document_line_id").notNull().references(() => documentLines.id),
  stationId: fk("station_id").notNull().references(() => kitchenStations.id),
  quantity: numeric("quantity", qty).notNull(),
  confirmedQty: numeric("confirmed_qty", qty),
  confirmedBy: text("confirmed_by"),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  confirmReason: text("confirm_reason"),
  confirmedFrom: text("confirmed_from"), // station | counter
  status: text("status").notNull().default("sent"), // sent | preparing | ready | served | voided | moved
  movedToTicketLineId: fk("moved_to_ticket_line_id"),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  preparingAt: timestamp("preparing_at", { withTimezone: true }),
  readyAt: timestamp("ready_at", { withTimezone: true }),
  servedAt: timestamp("served_at", { withTimezone: true }),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidReason: text("void_reason"),
}, (t) => [
  index("kitchen_ticket_lines_station_status_idx").on(t.stationId, t.status).where(sql`status in ('sent','preparing','ready')`),
  index("kitchen_ticket_lines_doc_line_idx").on(t.documentLineId),
  index("kitchen_ticket_lines_ticket_idx").on(t.ticketId), // ticket roll-up, KDS lines per ticket
]);

export const kitchenEvents = pgTable("kitchen_events", {
  id: id(),
  ticketId: fk("ticket_id").references(() => kitchenTickets.id),
  lineId: fk("line_id").references(() => documentLines.id),
  event: text("event").notNull(), // sent | preparing | ready | served | voided | reprinted | rejected | qty_confirmed | qty_changed | moved | called
  reason: text("reason"),
  actor: text("actor"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const tables_ = pgTable("tables_", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  name: text("name").notNull(),
  capacity: integer("capacity"),
  isActive: boolean("is_active").notNull().default(true),
  // docs/41 — QR menu: a table, an area (Counter, Garden, Room 12), or a link to share, each with a code of its own
  kind: text("kind").notNull().default("table").$type<"table" | "area" | "link">(),
  /** links only (docs/41 §4a): the price group its guests start on, and the sales agent its orders are for */
  priceGroupId: fk("price_group_id").references(() => priceGroups.id),
  agentId: fk("agent_id").references(() => users.id),
  /** the code's address, /m/<token>: `<business>-<random>`; a new one makes the printed code stop working */
  qrToken: text("qr_token"),
  qrEnabled: boolean("qr_enabled").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  ...softDelete,
}, (t) => [uniqueIndex("tables_qr_token_uq").on(t.qrToken).where(sql`qr_token is not null`)]);

export const deliveryZones = pgTable("delivery_zones", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  name: text("name").notNull(),
  charge: numeric("charge", money).default("0"),
  freeAbove: numeric("free_above", money),
  minOrder: numeric("min_order", money),
  maxDistanceKm: numeric("max_distance_km", { precision: 8, scale: 2 }),
  pincodes: text("pincodes").array(),
  polygon: jsonb("polygon"),
  etaMinutes: integer("eta_minutes"),
  isActive: boolean("is_active").notNull().default(true),
});

export const displayScreens = pgTable("display_screens", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  locationId: fk("location_id").notNull().references(() => locations.id),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("token_queue"), // token_queue | promo | cfd_idle
  scope: jsonb("scope").notNull().default(sql`'{}'::jsonb`),
  settings: jsonb("settings").notNull().default(sql`'{}'::jsonb`),
  devicePin: text("device_pin"),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  isActive: boolean("is_active").notNull().default(true),
});

export const kitchenCancelReasons = pgTable("kitchen_cancel_reasons", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  code: text("code").notNull(),
  name: text("name").notNull(),
  isStaffError: boolean("is_staff_error").notNull().default(false),
  requiresNote: boolean("requires_note").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [
  uniqueIndex("kitchen_cancel_reasons_uq").on(t.businessId, t.code)
]);
