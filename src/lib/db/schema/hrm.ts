import { pgTable, text, boolean, integer, date, jsonb, timestamp, index, uniqueIndex, check, primaryKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { documents } from "./documents";

// docs/32 — Staff & payroll (HRM), phase H1: the HR profile of a person in `users` (with or without a sign-in), their
// ID papers with expiry dates, and reminders. Pay, benefits and payroll (H2) come later.

export const EMPLOYMENT_TYPES = ["permanent", "temporary", "contract", "probation", "part_time"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export const STAFF_STATUSES = ["active", "on_leave", "resigned", "terminated", "absconded"] as const;
export type StaffStatus = (typeof STAFF_STATUSES)[number];

/** Which alert stages were already sent by the daily digest (`hrm_daily`), so each goes out once: { "30": iso, "7": iso, "0": iso }. */
export type NotifiedStages = Partial<Record<"30" | "7" | "0", string>>;

/** Editable lists: Manager, Cashier, Cutter, Driver… / Counter, Kitchen, Delivery… */
export const hrDesignations = pgTable("hr_designations", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
  ...softDelete,
}, (t) => [uniqueIndex("hr_designations_name_uq").on(t.businessId, sql`lower(${t.name})`).where(sql`deleted_at is null`)]);

export const hrDepartments = pgTable("hr_departments", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
  ...softDelete,
}, (t) => [uniqueIndex("hr_departments_name_uq").on(t.businessId, sql`lower(${t.name})`).where(sql`deleted_at is null`)]);

/** One row per person who is in HR (1:1 with users). The person's name, mobile and active flag stay on `users`. */
export const staffProfiles = pgTable("staff_profiles", {
  userId: fk("user_id").notNull().references(() => users.id),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  employeeCode: text("employee_code"),
  designationId: fk("designation_id").references(() => hrDesignations.id),
  departmentId: fk("department_id").references(() => hrDepartments.id),
  /** where they work: payroll by branch, salary cost per location (H2) */
  locationId: fk("location_id").references(() => locations.id),
  employmentType: text("employment_type").notNull().default("permanent").$type<EmploymentType>(),
  joinedOn: date("joined_on"),
  probationEndsOn: date("probation_ends_on"),
  contractEndsOn: date("contract_ends_on"),
  status: text("status").notNull().default("active").$type<StaffStatus>(),
  leftOn: date("left_on"),
  leavingReason: text("leaving_reason"),
  dateOfBirth: date("date_of_birth"),
  gender: text("gender"),
  /** ISO country code from the country master */
  nationality: text("nationality"),
  address: text("address"),
  emergencyName: text("emergency_name"),
  /** stored with its code like every phone (docs/06 §17) */
  emergencyPhone: text("emergency_phone"),
  bankName: text("bank_name"),
  bankAccountName: text("bank_account_name"),
  bankAccountNo: text("bank_account_no"),
  bankIban: text("bank_iban"),
  bankIfsc: text("bank_ifsc"),
  notes: text("notes"),
  /** contract / probation end alerts already sent: { contract: {...}, probation: {...} } */
  notified: jsonb("notified").$type<{ contract?: NotifiedStages; probation?: NotifiedStages }>().notNull().default({}),
  ...timestamps,
}, (t) => [
  primaryKey({ columns: [t.userId] }),
  uniqueIndex("staff_profiles_code_uq").on(t.businessId, t.employeeCode).where(sql`employee_code is not null`),
  index("staff_profiles_business_idx").on(t.businessId, t.status),
  check("staff_profiles_type_chk", sql`employment_type in ('permanent','temporary','contract','probation','part_time')`),
  check("staff_profiles_status_chk", sql`status in ('active','on_leave','resigned','terminated','absconded')`),
]);

/** Passport, Iqama, Visa, Work permit, Health card, Insurance card, Driving licence… (seeded by country, editable). */
export const hrDocumentTypes = pgTable("hr_document_types", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  hasExpiry: boolean("has_expiry").notNull().default(true),
  /** default lead time for the reminder, in days */
  remindDays: integer("remind_days").notNull().default(30),
  /** every active staff member should have one: shows as Missing until they do */
  isRequired: boolean("is_required").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
  ...softDelete,
}, (t) => [
  uniqueIndex("hr_document_types_name_uq").on(t.businessId, sql`lower(${t.name})`).where(sql`deleted_at is null`),
  check("hr_document_types_remind_chk", sql`remind_days between 0 and 365`),
]);

export const STAFF_DOCUMENT_STATUSES = ["current", "replaced", "cancelled"] as const;
export type StaffDocumentStatus = (typeof STAFF_DOCUMENT_STATUSES)[number];

/** One ID / permit of a person. Renewing writes a new row and marks this one `replaced` (history stays). */
export const staffDocuments = pgTable("staff_documents", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  documentTypeId: fk("document_type_id").notNull().references(() => hrDocumentTypes.id),
  number: text("number"),
  issuedOn: date("issued_on"),
  expiresOn: date("expires_on"),
  issuedBy: text("issued_by"),
  /** null = the type's lead time */
  remindDays: integer("remind_days"),
  status: text("status").notNull().default("current").$type<StaffDocumentStatus>(),
  replacedById: fk("replaced_by_id"),
  /** the renewal / issue fee, posted as an expense "for" the person */
  expenseDocumentId: fk("expense_document_id").references(() => documents.id),
  notes: text("notes"),
  notified: jsonb("notified").$type<NotifiedStages>().notNull().default({}),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
}, (t) => [
  index("staff_documents_user_idx").on(t.businessId, t.userId, t.status),
  index("staff_documents_expiry_idx").on(t.businessId, t.expiresOn).where(sql`status = 'current'`),
  check("staff_documents_status_chk", sql`status in ('current','replaced','cancelled')`),
  check("staff_documents_remind_chk", sql`remind_days is null or remind_days between 0 and 365`),
]);

/** Free reminders: "Medical test", "Salary review", "Return company phone". user_id null = not about one person. */
export const staffReminders = pgTable("staff_reminders", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").references(() => users.id),
  title: text("title").notNull(),
  dueOn: date("due_on").notNull(),
  remindDays: integer("remind_days").notNull().default(7),
  /** null = once; else Done moves it on by this many months */
  repeatMonths: integer("repeat_months"),
  doneAt: timestamp("done_at", { withTimezone: true }),
  doneBy: fk("done_by").references(() => users.id),
  notes: text("notes"),
  notified: jsonb("notified").$type<NotifiedStages>().notNull().default({}),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
  ...softDelete,
}, (t) => [
  index("staff_reminders_due_idx").on(t.businessId, t.dueOn).where(sql`done_at is null and deleted_at is null`),
  check("staff_reminders_remind_chk", sql`remind_days between 0 and 365`),
  check("staff_reminders_repeat_chk", sql`repeat_months is null or repeat_months between 1 and 120`),
]);
