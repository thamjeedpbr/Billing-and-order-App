import { sql } from "drizzle-orm";
import { pgTable, text, integer, jsonb, uuid, timestamp, bigint, uniqueIndex, index } from "drizzle-orm/pg-core";
import { id, fk, timestamps } from "./_shared";
import { businesses, locations } from "./tenant";
import { documents } from "./documents";

/**
 * Saudi Arabia — ZATCA e-invoicing Phase 2 (docs/modules/tax-and-invoice-templates.md §ZATCA). Both tables are local
 * to each database (not synced, like number_sequences): an EGS unit's invoice counter and hash chain belong to the
 * machine that signs, so a PC working offline is its own EGS unit.
 *
 * Cloud copy (docs/36 §9): a PC sends its units (without the private key), signed bills, versions and sends up to the
 * website, which keeps them here with `node` = that PC (S1, S2…). On the website `node` null = signed here; on a PC,
 * an attempt with `node` "W" is a send the website made for one of this PC's bills. Only rows with `node` null sign.
 */

/** The EGS unit (e-invoice generation solution) ZATCA knows this install by: its key, its CSIDs, and its chain. */
export const zatcaUnits = pgTable("zatca_units", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  /** The shop this unit signs for; null = the whole business (every shop without a unit of its own). */
  locationId: fk("location_id").references(() => locations.id),
  env: text("env").notNull().default("sandbox"),              // sandbox | simulation | production
  commonName: text("common_name").notNull(),
  serialNumber: text("serial_number").notNull(),              // 1-<solution>|2-<model>|3-<serial>
  orgUnit: text("org_unit").notNull(),
  invoiceTypes: text("invoice_types").notNull().default("1100"),
  /**
   * The company and branch this device signs as, typed when it was set up (Settings › ZATCA › Set up a unit): legal
   * name, VAT number, CRN, industry, national address. On its CSR and on every invoice it signs. Null on units set up
   * before 2026-12-07: those sign as the business (Settings › Business) and the shop's / business's ZATCA address.
   */
  seller: jsonb("seller").$type<{ name: string; vatNumber: string; crn: string; industry: string; address: { street: string; building: string; district: string; city: string; postalZone: string; additional: string } }>(),
  privateKey: text("private_key").notNull(),                  // sealed (secret-box), hex secp256k1 key
  csr: text("csr"),
  complianceRequestId: text("compliance_request_id"),
  complianceToken: text("compliance_token"),
  complianceSecret: text("compliance_secret"),                // sealed
  productionToken: text("production_token"),
  productionSecret: text("production_secret"),                // sealed
  certificate: text("certificate"),                           // the production CSID certificate, base64 DER
  certExpiresAt: timestamp("cert_expires_at", { withTimezone: true }),
  status: text("status").notNull().default("new"),            // new | compliance | active | failed | retired
  icv: bigint("icv", { mode: "number" }).notNull().default(0), // last invoice counter value used
  lastHash: text("last_hash"),                                // the last signed invoice's hash (next PIH)
  lastError: text("last_error"),
  /** website only: the PC this unit is on (a copy — it never signs here); null = this database's own unit */
  node: text("node"),
  /** the PC's name as it was registered */
  nodeName: text("node_name"),
  /** the unit's id on that PC */
  remoteId: bigint("remote_id", { mode: "number" }),
  ...timestamps,
}, (t) => [index("zatca_units_business_idx").on(t.businessId, t.status), index("zatca_units_location_idx").on(t.locationId, t.status),
  uniqueIndex("zatca_units_remote_uq").on(t.businessId, t.node, t.remoteId).where(sql`node is not null`)]);

/** One signed invoice / credit note and what ZATCA said about it. */
export const zatcaDocuments = pgTable("zatca_documents", {
  documentId: fk("document_id").primaryKey().references(() => documents.id),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  unitId: fk("unit_id").notNull().references(() => zatcaUnits.id),
  kind: text("kind").notNull(),                               // standard (cleared) | simplified (reported)
  docType: text("doc_type").notNull(),                        // invoice | credit | debit
  uuid: uuid("uuid").notNull(),
  icv: bigint("icv", { mode: "number" }).notNull(),
  pih: text("pih").notNull(),
  hash: text("hash").notNull(),
  qr: text("qr").notNull(),
  xml: text("xml").notNull(),
  status: text("status").notNull().default("pending"),        // pending | reported | cleared | warning | rejected | error
  attempts: integer("attempts").notNull().default(0),
  http: integer("http"),
  warnings: jsonb("warnings").$type<string[]>(),
  errors: jsonb("errors").$type<string[]>(),
  clearedXml: text("cleared_xml"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  /** website only: the PC that signed it (null = signed here) */
  node: text("node"),
  /** website only: when the PC would send it (its send times); the website sends it once it is overdue */
  sendAfter: timestamp("send_after", { withTimezone: true }),
  /** website only: when the website last sent it for the PC, and when the PC took that answer */
  cloudChangedAt: timestamp("cloud_changed_at", { withTimezone: true }),
  nodeToldAt: timestamp("node_told_at", { withTimezone: true }),
  /** PC only: the `updated_at` this row had when the website last took it (null = never sent up) */
  upAt: timestamp("up_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("zatca_documents_unit_icv_uq").on(t.unitId, t.icv),
  index("zatca_documents_status_idx").on(t.businessId, t.status),
]);

/**
 * Every send of a signed bill to ZATCA and what came back (docs/36 M7): the bill's history in Settings › ZATCA › Bills,
 * and the answer time (M4). `uuid` says which signed version was sent — a bill signed again has a new one.
 */
export const zatcaAttempts = pgTable("zatca_attempts", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  documentId: fk("document_id").notNull().references(() => documents.id),
  uuid: uuid("uuid").notNull(),
  /** clearance | reporting | reporting (clearance off) */
  mode: text("mode").notNull(),
  http: integer("http").notNull().default(0),
  status: text("status").notNull(),
  ms: integer("ms"),
  warnings: jsonb("warnings").$type<string[]>(),
  errors: jsonb("errors").$type<string[]>(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  /** who sent it, when not this database: on the website the PC (S1…), on a PC "W" (the website sent it) */
  node: text("node"),
  /** website only: the attempt's id on the PC */
  remoteId: bigint("remote_id", { mode: "number" }),
  /** PC only: when the website took it (null = not sent up yet) */
  upAt: timestamp("up_at", { withTimezone: true }),
}, (t) => [index("zatca_attempts_document_idx").on(t.documentId, t.at), index("zatca_attempts_business_idx").on(t.businessId, t.at),
  uniqueIndex("zatca_attempts_remote_uq").on(t.businessId, t.node, t.remoteId).where(sql`remote_id is not null`)]);

/**
 * A signed version of a bill that was replaced by "Fix and sign again" (docs/36 C1). It stays in the device's chain
 * (the next bill's PIH points to it), so the chain check reads these too.
 */
export const zatcaVersions = pgTable("zatca_versions", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  documentId: fk("document_id").notNull().references(() => documents.id),
  unitId: fk("unit_id").notNull().references(() => zatcaUnits.id),
  kind: text("kind").notNull(),
  docType: text("doc_type").notNull(),
  uuid: uuid("uuid").notNull(),
  icv: bigint("icv", { mode: "number" }).notNull(),
  pih: text("pih").notNull(),
  hash: text("hash").notNull(),
  xml: text("xml").notNull(),
  status: text("status").notNull(),
  http: integer("http"),
  errors: jsonb("errors").$type<string[]>(),
  warnings: jsonb("warnings").$type<string[]>(),
  signedAt: timestamp("signed_at", { withTimezone: true }).notNull(),
  replacedAt: timestamp("replaced_at", { withTimezone: true }).notNull().defaultNow(),
  /** PC only: when the website took it (null = not sent up yet) */
  upAt: timestamp("up_at", { withTimezone: true }),
}, (t) => [index("zatca_versions_document_idx").on(t.documentId), uniqueIndex("zatca_versions_unit_icv_uq").on(t.unitId, t.icv)]);

/**
 * docs/36 M1: a ZATCA problem already told to the owner (by email from the hourly watch), so each one is sent once —
 * a rejected bill, a device's outage, overdue bills (once a day), a certificate at 30 / 7 days. `key` names the problem.
 */
export const zatcaNotices = pgTable("zatca_notices", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  key: text("key").notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("zatca_notices_business_key_uq").on(t.businessId, t.key)]);
