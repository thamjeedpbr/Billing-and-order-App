import { pgTable, text, boolean, integer, numeric, date, jsonb, timestamp, index, uniqueIndex, check, primaryKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { documents } from "./documents";
import { expenseCategories } from "./master";

// docs/32 — Staff & payroll (HRM), phase H1: the HR profile of a person in `users` (with or without a sign-in), their
// ID papers with expiry dates, and reminders. H2: what they are paid (staff_pay, staff_pay_items), their benefits, and
// payroll runs that post each person's salary as an expense through their staff ledger (docs/32 §5, §7).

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

// ───────────────────────────── H2: pay (docs/32 §7.1) ─────────────────────────────

export const PAY_BASES = ["hourly", "daily", "weekly", "monthly", "yearly"] as const;
export type PayBasis = (typeof PAY_BASES)[number];
export const PAY_CYCLES = ["weekly", "fortnightly", "monthly", "yearly"] as const;
export type PayCycle = (typeof PAY_CYCLES)[number];
/** How a month's salary is shared out per day: real days in that month, or always 30. */
export const DAY_RULES = ["calendar", "fixed_30"] as const;
export type DayRule = (typeof DAY_RULES)[number];

/** What a person is paid: one row per change; the row in force on a day is the one with the latest effective_from <= that day. */
export const staffPay = pgTable("staff_pay", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  effectiveFrom: date("effective_from").notNull(),
  /** the rate is per hour / day / week / month / year */
  basis: text("basis").$type<PayBasis>().notNull(),
  rate: numeric("rate", money).notNull(),
  /** how often a payroll run pays them */
  payCycle: text("pay_cycle").$type<PayCycle>().notNull().default("monthly"),
  hoursPerDay: numeric("hours_per_day", { precision: 6, scale: 2 }).notNull().default("8"),
  dayRule: text("day_rule").$type<DayRule>().notNull().default("calendar"),
  /** per hour; null = hour rate × 1.5 */
  overtimeRate: numeric("overtime_rate", money),
  /** most of an advance set off per run; null = all of it */
  advanceRecovery: numeric("advance_recovery", money),
  /** what the salary posts to; null = "Salaries & wages" */
  salaryCategoryId: fk("salary_category_id").references(() => expenseCategories.id),
  notes: text("notes"),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
}, (t) => [
  uniqueIndex("staff_pay_from_uq").on(t.businessId, t.userId, t.effectiveFrom),
  check("staff_pay_basis_chk", sql`basis in ('hourly','daily','weekly','monthly','yearly')`),
  check("staff_pay_cycle_chk", sql`pay_cycle in ('weekly','fortnightly','monthly','yearly')`),
  check("staff_pay_rule_chk", sql`day_rule in ('calendar','fixed_30')`),
  check("staff_pay_rate_chk", sql`rate >= 0`),
]);

/** Fixed extra earnings or deductions outside benefits — mess charge, a bonus for three months. Amount per pay run. */
export const staffPayItems = pgTable("staff_pay_items", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  kind: text("kind").$type<"earning" | "deduction">().notNull(),
  name: text("name").notNull(),
  amount: numeric("amount", money).notNull(),
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  active: boolean("active").notNull().default(true),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
  ...softDelete,
}, (t) => [
  index("staff_pay_items_user_idx").on(t.businessId, t.userId),
  check("staff_pay_items_kind_chk", sql`kind in ('earning','deduction')`),
  check("staff_pay_items_amount_chk", sql`amount > 0`),
]);

// ───────────────────────────── H2: benefits (docs/32 §5) ─────────────────────────────

/** allowance: paid with salary · entitlement: one every N months (air ticket) · cover: a policy with an expiry (insurance) */
export const BENEFIT_KINDS = ["allowance", "entitlement", "cover"] as const;
export type BenefitKind = (typeof BENEFIT_KINDS)[number];

export const hrBenefitTypes = pgTable("hr_benefit_types", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  kind: text("kind").$type<BenefitKind>().notNull(),
  /** allowance: a fixed amount a month, or a percent of basic */
  calc: text("calc").$type<"fixed" | "percent_of_basic">().notNull().default("fixed"),
  /** entitlement: one every N months */
  everyMonths: integer("every_months"),
  remindDays: integer("remind_days").notNull().default(30),
  /** what giving it (a ticket, a premium) posts to; null = "Staff benefits" */
  expenseCategoryId: fk("expense_category_id").references(() => expenseCategories.id),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
  ...softDelete,
}, (t) => [
  uniqueIndex("hr_benefit_types_name_uq").on(t.businessId, sql`lower(${t.name})`).where(sql`deleted_at is null`),
  check("hr_benefit_types_kind_chk", sql`kind in ('allowance','entitlement','cover')`),
  check("hr_benefit_types_calc_chk", sql`calc in ('fixed','percent_of_basic')`),
  check("hr_benefit_types_every_chk", sql`every_months is null or every_months between 1 and 120`),
]);

/** A benefit one person gets, with their own amount and dates. */
export const staffBenefits = pgTable("staff_benefits", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  benefitTypeId: fk("benefit_type_id").notNull().references(() => hrBenefitTypes.id),
  /** allowance: a month (fixed) or a percent of basic · entitlement: up to this value (ticket up to 1,500) · cover: the premium */
  amount: numeric("amount", money),
  provider: text("provider"),
  policyNo: text("policy_no"),
  coverAmount: numeric("cover_amount", money),
  /** cover: policy dates (ends_on → reminder) · allowance: optional dates */
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  /** entitlement: when the next one is due */
  nextDueOn: date("next_due_on"),
  active: boolean("active").notNull().default(true),
  notes: text("notes"),
  notified: jsonb("notified").$type<NotifiedStages>().notNull().default({}),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
  ...softDelete,
}, (t) => [
  index("staff_benefits_user_idx").on(t.businessId, t.userId),
]);

/** A ticket given, a premium paid: the cost posts as an expense for the person (cancelling the expense voids the use). */
export const staffBenefitUses = pgTable("staff_benefit_uses", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  staffBenefitId: fk("staff_benefit_id").notNull().references(() => staffBenefits.id),
  usedOn: date("used_on").notNull(),
  amount: numeric("amount", money),
  expenseDocumentId: fk("expense_document_id").references(() => documents.id),
  notes: text("notes"),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
}, (t) => [
  index("staff_benefit_uses_benefit_idx").on(t.staffBenefitId),
]);

// ───────────────────────────── H2: payroll runs (docs/32 §7.2) ─────────────────────────────

export const PAYROLL_STATUSES = ["draft", "approved", "paid", "cancelled"] as const;
export type PayrollStatus = (typeof PAYROLL_STATUSES)[number];

/** One line of a payslip: basic, an allowance, overtime, an extra, a deduction, unpaid leave, advance set off. */
export type PayPart = { type: "basic" | "allowance" | "overtime" | "earning" | "deduction" | "unpaid_leave" | "advance"; name: string; amount: string; note?: string };

export const payrollRuns = pgTable("payroll_runs", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  /** where the salary expenses post; null = each person's own location */
  locationId: fk("location_id").references(() => locations.id),
  runNo: text("run_no").notNull(),
  cycle: text("cycle").$type<PayCycle>().notNull(),
  periodFrom: date("period_from").notNull(),
  periodTo: date("period_to").notNull(),
  payDate: date("pay_date").notNull(),
  status: text("status").$type<PayrollStatus>().notNull().default("draft"),
  notes: text("notes"),
  createdBy: fk("created_by").references(() => users.id),
  approvedBy: fk("approved_by").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("payroll_runs_no_uq").on(t.businessId, t.runNo),
  index("payroll_runs_period_idx").on(t.businessId, t.periodFrom),
  check("payroll_runs_status_chk", sql`status in ('draft','approved','paid','cancelled')`),
  check("payroll_runs_period_chk", sql`period_to >= period_from`),
]);

export const payrollLines = pgTable("payroll_lines", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  runId: fk("run_id").notNull().references(() => payrollRuns.id),
  userId: fk("user_id").notNull().references(() => users.id),
  periodFrom: date("period_from").notNull(),
  basis: text("basis").$type<PayBasis>().notNull(),
  rate: numeric("rate", money).notNull(),
  /** days / hours worked for daily and hourly pay; days employed in the period for the others */
  units: numeric("units", money).notNull(),
  unpaidDays: numeric("unpaid_days", money).notNull().default("0"),
  overtimeHours: numeric("overtime_hours", money).notNull().default("0"),
  gross: numeric("gross", money).notNull(),
  deductions: numeric("deductions", money).notNull().default("0"),
  advanceRecovery: numeric("advance_recovery", money).notNull().default("0"),
  net: numeric("net", money).notNull(),
  breakdown: jsonb("breakdown").$type<PayPart[]>().notNull().default([]),
  /** the salary expense, posted on approve */
  expenseDocumentId: fk("expense_document_id").references(() => documents.id),
  notes: text("notes"),
  /** set when the run is cancelled, so the person can be paid for this period again */
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index("payroll_lines_run_idx").on(t.runId),
  uniqueIndex("payroll_lines_once_uq").on(t.businessId, t.userId, t.periodFrom).where(sql`cancelled_at is null`),
]);
