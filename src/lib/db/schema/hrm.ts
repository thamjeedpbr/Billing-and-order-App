import { pgTable, text, boolean, integer, numeric, date, jsonb, timestamp, index, uniqueIndex, check, primaryKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { id, fk, timestamps, softDelete, money } from "./_shared";
import { businesses, locations } from "./tenant";
import { users } from "./auth";
import { documents } from "./documents";
import { expenseCategories } from "./master";
import { ledgers } from "./accounts";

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
  /** H4: their bank's routing / agent code (UAE WPS SIF needs it per person) */
  bankRouting: text("bank_routing"),
  notes: text("notes"),
  /** Profit by module (docs/mockups/pl-by-module.html): the module their pay counts under — shop | repair | used | rental; null = whole business (shared) */
  plModule: text("pl_module"),
  /** H3: days of the week they are off, 0 = Sunday … 6 = Saturday; null / empty = none */
  weekOffDays: integer("week_off_days").array(),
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
  /** H4: an allowance that counts in the wage end of service is worked on (housing in Saudi) */
  inEos: boolean("in_eos").notNull().default(false),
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
/**
 * One piece of a payslip. `statutory` = a deduction rule's share taken from salary (in the deductions total);
 * `employer` = what the business pays on top for a rule (informational: not in gross, deductions or net);
 * `ctc` = in CTC mode, the business share taken out of the salary before it becomes gross.
 * `ref`: what it came from — `allowance:<typeId>`, `rule:<ruleId>`.
 */
export type PayPart = { type: "basic" | "allowance" | "overtime" | "earning" | "deduction" | "unpaid_leave" | "advance" | "statutory" | "employer" | "ctc"; name: string; amount: string; note?: string; ref?: string };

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
  /** deduction rules: the part of `deductions` they took from salary (owed to the government, not to the person) */
  statutory: numeric("statutory", money).notNull().default("0"),
  /** deduction rules: what the business pays on top (not in gross / net) */
  employer: numeric("employer", money).notNull().default("0"),
  /** H3: days / unpaid days / overtime were typed on the run (not taken from attendance) */
  typed: boolean("typed").notNull().default(false),
  /** H3: what attendance said for the period, when the figures came from it */
  attendance: jsonb("attendance").$type<AttendanceSummary | null>(),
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


// ───────────────────────────── H3: attendance and leave (docs/32 §8) ─────────────────────────────

/** What attendance said for a period: used by payroll and shown on the run. */
export type AttendanceSummary = {
  workDays: number; worked: number; absent: number; half: number; paidLeave: number; unpaidLeave: number;
  offWorked: number; hours: number | null; overtime: number;
};

/** A day off for everyone (or one location). Daily wages aren't paid on it unless they worked. */
export const hrHolidays = pgTable("hr_holidays", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  day: date("day").notNull(),
  name: text("name").notNull(),
  /** null = every location */
  locationId: fk("location_id").references(() => locations.id),
  ...timestamps,
  ...softDelete,
}, (t) => [
  index("hr_holidays_day_idx").on(t.businessId, t.day),
]);

export const hrLeaveTypes = pgTable("hr_leave_types", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  paid: boolean("paid").notNull().default(true),
  /** days a year; null = no limit (unpaid leave) */
  daysPerYear: numeric("days_per_year", { precision: 6, scale: 1 }),
  /** most unused days carried into the next year; 0 = none */
  carryMax: numeric("carry_max", { precision: 6, scale: 1 }).notNull().default("0"),
  /** H4: unused days are paid out in the final settlement */
  encash: boolean("encash").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
  ...softDelete,
}, (t) => [
  uniqueIndex("hr_leave_types_name_uq").on(t.businessId, sql`lower(${t.name})`).where(sql`deleted_at is null`),
]);

/** One person's leave for one type and calendar year, when it differs from the type's own: given and carried over. */
export const staffLeaveBalances = pgTable("staff_leave_balances", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  leaveTypeId: fk("leave_type_id").notNull().references(() => hrLeaveTypes.id),
  year: integer("year").notNull(),
  /** null = the type's days a year */
  entitled: numeric("entitled", { precision: 6, scale: 1 }),
  /** null = worked out from last year (up to the type's carry-over) */
  carried: numeric("carried", { precision: 6, scale: 1 }),
  notes: text("notes"),
  ...timestamps,
}, (t) => [
  uniqueIndex("staff_leave_balances_uq").on(t.businessId, t.userId, t.leaveTypeId, t.year),
]);

export const LEAVE_STATUSES = ["pending", "approved", "rejected", "cancelled"] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

export const hrLeaveRequests = pgTable("hr_leave_requests", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  leaveTypeId: fk("leave_type_id").notNull().references(() => hrLeaveTypes.id),
  fromDay: date("from_day").notNull(),
  toDay: date("to_day").notNull(),
  halfDay: boolean("half_day").notNull().default(false),
  /** working days it takes (week-offs and holidays skipped) */
  days: numeric("days", { precision: 6, scale: 1 }).notNull(),
  reason: text("reason"),
  status: text("status").$type<LeaveStatus>().notNull().default("pending"),
  decidedBy: fk("decided_by").references(() => users.id),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
}, (t) => [
  index("hr_leave_requests_user_idx").on(t.businessId, t.userId, t.fromDay),
  index("hr_leave_requests_status_idx").on(t.businessId, t.status),
  check("hr_leave_requests_status_chk", sql`status in ('pending','approved','rejected','cancelled')`),
  check("hr_leave_requests_dates_chk", sql`to_day >= from_day`),
]);

/**
 * A day that wasn't an ordinary working day for someone — absent, half day, on leave — or one with hours, overtime or
 * clock times. A day without a row counts as worked (or off, on their week-off / a holiday).
 */
export const ATTENDANCE_STATUSES = ["present", "absent", "half", "leave"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const hrAttendance = pgTable("hr_attendance", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  day: date("day").notNull(),
  status: text("status").$type<AttendanceStatus>().notNull().default("present"),
  /** leave / half: the leave taken (half day + leave = half worked, half on leave) */
  leaveTypeId: fk("leave_type_id").references(() => hrLeaveTypes.id),
  leaveRequestId: fk("leave_request_id").references(() => hrLeaveRequests.id),
  hours: numeric("hours", { precision: 6, scale: 2 }),
  overtimeHours: numeric("overtime_hours", { precision: 6, scale: 2 }).notNull().default("0"),
  inAt: timestamp("in_at", { withTimezone: true }),
  outAt: timestamp("out_at", { withTimezone: true }),
  note: text("note"),
  /** grid | clock | leave */
  source: text("source").notNull().default("grid"),
  updatedBy: fk("updated_by").references(() => users.id),
  ...timestamps,
}, (t) => [
  uniqueIndex("hr_attendance_day_uq").on(t.businessId, t.userId, t.day),
  index("hr_attendance_month_idx").on(t.businessId, t.day),
  check("hr_attendance_status_chk", sql`status in ('present','absent','half','leave')`),
]);


// ───────────────────────────── H4: end of service (docs/32 §9) ─────────────────────────────

/** A band of service: from year … to year (null = no end), and days of wage a year / share kept on resigning. */
export type EosTier = { from: number; to: number | null; days: number };
export type EosShare = { from: number; to: number | null; share: number };
export const EOS_RULES = ["SA", "AE", "IN", "custom", "none"] as const;
export type EosRuleKind = (typeof EOS_RULES)[number];

/** The business's end-of-service rule (one row; absent = the country's default). */
export const hrEosRules = pgTable("hr_eos_rules", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  rule: text("rule").$type<EosRuleKind>().notNull(),
  tiers: jsonb("tiers").$type<EosTier[]>().notNull().default([]),
  /** on resigning, the share of the full amount by years of service; empty = all of it */
  resign: jsonb("resign").$type<EosShare[]>().notNull().default([]),
  /** no end of service before this many years */
  minYears: numeric("min_years", { precision: 6, scale: 2 }).notNull().default("0"),
  /** a day's wage = month ÷ this (30 Saudi, 26 India, 365/12 UAE) */
  dayDivisor: numeric("day_divisor", { precision: 8, scale: 4 }).notNull().default("30"),
  /** India: only completed years count, and more than six months counts as a year */
  completedYears: boolean("completed_years").notNull().default(false),
  /** at most this many months' wage (UAE 24); null = no cap */
  capMonths: numeric("cap_months", { precision: 6, scale: 2 }),
  /** at most this amount (India ₹20,00,000); null = no cap */
  capAmount: numeric("cap_amount", money),
  /** the wage includes basic pay; allowances ticked "in_eos" add to it */
  ...timestamps,
}, (t) => [uniqueIndex("hr_eos_rules_business_uq").on(t.businessId)]);

export const SETTLEMENT_STATUSES = ["draft", "approved", "paid", "cancelled"] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];
export const LEAVING_REASONS = ["resigned", "terminated", "contract_end"] as const;
export type LeavingReason = (typeof LEAVING_REASONS)[number];
/** One line of a final settlement. typed = the amount was typed over (worked-out lines only). */
export type SettlementLine = {
  key: "salary" | "leave" | "eos" | "add" | "deduct" | "advance"; name: string; note: string | null; amount: string;
  typed?: boolean; calc?: string | null; documentId?: number | null;
};

/** A final settlement: everything owed and owing when someone leaves, posted like payroll (docs/mockups/hrm-end-of-service.html). */
export const staffSettlements = pgTable("staff_settlements", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  settlementNo: text("settlement_no").notNull(),
  userId: fk("user_id").notNull().references(() => users.id),
  joinedOn: date("joined_on"),
  lastDay: date("last_day").notNull(),
  reason: text("reason").$type<LeavingReason>().notNull(),
  status: text("status").$type<SettlementStatus>().notNull().default("draft"),
  /** the month's wage end of service and leave are worked on */
  wage: numeric("wage", money).notNull().default("0"),
  /** salary from … to (the day after they were last paid up to the last day); null = nothing due */
  salaryFrom: date("salary_from"),
  lines: jsonb("lines").$type<SettlementLine[]>().notNull().default([]),
  total: numeric("total", money).notNull().default("0"),
  /** the one-person payroll run for the salary part */
  payrollRunId: fk("payroll_run_id").references(() => payrollRuns.id),
  locationId: fk("location_id").references(() => locations.id),
  notes: text("notes"),
  approvedBy: fk("approved_by").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdBy: fk("created_by").references(() => users.id),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("staff_settlements_no_uq").on(t.businessId, t.settlementNo),
  uniqueIndex("staff_settlements_open_uq").on(t.businessId, t.userId).where(sql`status <> 'cancelled'`),
  check("staff_settlements_status_chk", sql`status in ('draft','approved','paid','cancelled')`),
  check("staff_settlements_reason_chk", sql`reason in ('resigned','terminated','contract_end')`),
]);

/** H4: bank / WPS salary file settings, in `businesses.settings.hrBank`. */
export const BANK_FILE_FORMATS = ["ae_sif", "sa_csv", "in_neft", "csv"] as const;
export type BankFileFormat = (typeof BANK_FILE_FORMATS)[number];
export type HrBankSettings = {
  format?: BankFileFormat;
  /** UAE: MOL establishment number (13 digits) · Saudi: the company's bank or MOL number */
  employerId?: string;
  /** UAE: the employer's bank routing code (9 digits) */
  routingCode?: string;
  /** Saudi: the company's account / IBAN the salaries are paid from */
  debitAccount?: string;
  /** which paper type holds the labour card / MOL personal number */
  labourPaperTypeId?: number | null;
  /** which paper type holds the Iqama / national ID */
  idPaperTypeId?: number | null;
};


// ───────────────────────────── deduction rules (PF, ESI, GOSI, professional tax …) ─────────────────────────────

/**
 * What a rule is worked out on: `basic` (basic pay less unpaid leave), `allowance:<benefitTypeId>`, `all_allowances`,
 * `overtime`, `extras` (fixed extra earnings).
 */
export type DeductionBasePart = string;
export const DEDUCTION_METHODS = ["percent", "fixed", "slab"] as const;
export type DeductionMethod = (typeof DEDUCTION_METHODS)[number];
export const DEDUCTION_ROUNDING = ["none", "nearest", "up"] as const;
export type DeductionRounding = (typeof DEDUCTION_ROUNDING)[number];
/** slab: base from … to (null = no end) → the amount taken from salary for the month */
export type DeductionSlab = { from: number; to: number | null; amount: number };
/**
 * "Applies only if": nationality is / isn't (country codes), gross up to / from (a month's amount), location is / isn't
 * (ids), employment type is / isn't, months (1–12: the period's last month is one of them).
 */
export type DeductionCondition =
  | { field: "nationality" | "location" | "employment_type"; op: "is" | "is_not"; value: Array<string | number> }
  | { field: "gross"; op: "lte" | "gte"; value: number }
  | { field: "months"; op: "in"; value: number[] };
/**
 * docs/32 §7.6 — the standard rules a business starts with, by country (PF, ESI, GOSI …). A platform table: no
 * business_id; the super admin adds and edits them (Super admin › Payroll rules). A business copies them into its own
 * hr_deduction_rules ("Load … rules again"), matched by `key`.
 *
 * base_parts as in hr_deduction_rules, plus `named:<words>` — the business's first allowance type whose name has one of
 * the words (separated by |; a word of 3 letters or fewer must stand alone), e.g. named:housing|hra|accommodation|rent.
 */
export const deductionStarterRules = pgTable("deduction_starter_rules", {
  id: id(),
  countryCode: text("country_code").notNull(),
  /** stays the same once businesses have loaded it (in_pf, sa_gosi_saudi) */
  key: text("key").notNull(),
  name: text("name").notNull(),
  shortName: text("short_name"),
  baseParts: text("base_parts").array().notNull().default(sql`'{basic}'::text[]`),
  method: text("method").$type<DeductionMethod>().notNull().default("percent"),
  employeePct: numeric("employee_pct", { precision: 8, scale: 4 }).notNull().default("0"),
  employerPct: numeric("employer_pct", { precision: 8, scale: 4 }).notNull().default("0"),
  employeeFixed: numeric("employee_fixed", money).notNull().default("0"),
  employerFixed: numeric("employer_fixed", money).notNull().default("0"),
  slabs: jsonb("slabs").$type<DeductionSlab[]>().notNull().default([]),
  baseMin: numeric("base_min", money),
  baseMax: numeric("base_max", money),
  rounding: text("rounding").$type<DeductionRounding>().notNull().default("nearest"),
  conditions: jsonb("conditions").$type<DeductionCondition[]>().notNull().default([]),
  /** the ledger the money is owed on ("PF payable") and the business-share expense head (null = no business share) */
  payableName: text("payable_name").notNull(),
  employerHeadName: text("employer_head_name"),
  dueDay: integer("due_day").notNull().default(15),
  /** loaded turned on (false: added turned off, e.g. GPSSA) */
  onWhenLoaded: boolean("on_when_loaded").notNull().default(true),
  /** false = retired: no longer loaded into businesses (ones already loaded stay) */
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
}, (t) => [
  uniqueIndex("deduction_starter_rules_key_uq").on(t.key),
  index("deduction_starter_rules_country_idx").on(t.countryCode),
  check("deduction_starter_rules_method_chk", sql`method in ('percent','fixed','slab')`),
  check("deduction_starter_rules_rounding_chk", sql`rounding in ('none','nearest','up')`),
  check("deduction_starter_rules_due_chk", sql`due_day between 1 and 31`),
]);

export const hrDeductionRules = pgTable("hr_deduction_rules", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  name: text("name").notNull(),
  /** short name for the payroll grid (PF, ESI, GOSI) */
  shortName: text("short_name"),
  baseParts: text("base_parts").array().notNull().default(sql`'{basic}'::text[]`),
  method: text("method").$type<DeductionMethod>().notNull().default("percent"),
  /** percent: of the base · fixed: an amount a month */
  employeePct: numeric("employee_pct", { precision: 8, scale: 4 }).notNull().default("0"),
  employerPct: numeric("employer_pct", { precision: 8, scale: 4 }).notNull().default("0"),
  employeeFixed: numeric("employee_fixed", money).notNull().default("0"),
  employerFixed: numeric("employer_fixed", money).notNull().default("0"),
  slabs: jsonb("slabs").$type<DeductionSlab[]>().notNull().default([]),
  /** the base is at least / at most this a month (GOSI SAR 1,500–45,000, PF ₹15,000); null = no limit */
  baseMin: numeric("base_min", money),
  baseMax: numeric("base_max", money),
  rounding: text("rounding").$type<DeductionRounding>().notNull().default("nearest"),
  conditions: jsonb("conditions").$type<DeductionCondition[]>().notNull().default([]),
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  active: boolean("active").notNull().default(true),
  /** the chart ledger (Provisions & Payables) the money is owed on until it is paid to the government */
  payableLedgerId: fk("payable_ledger_id").references(() => ledgers.id),
  /** the expense head the business share posts to */
  employerCategoryId: fk("employer_category_id").references(() => expenseCategories.id),
  /** days after the month the money is due (PF / ESI 15, GOSI 15) */
  dueDay: integer("due_day").notNull().default(15),
  /** the starter rule it was loaded from (deduction_starter_rules.key) */
  preset: text("preset"),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
  ...softDelete,
}, (t) => [
  index("hr_deduction_rules_business_idx").on(t.businessId),
  uniqueIndex("hr_deduction_rules_name_uq").on(t.businessId, sql`lower(${t.name})`).where(sql`deleted_at is null`),
  check("hr_deduction_rules_method_chk", sql`method in ('percent','fixed','slab')`),
  check("hr_deduction_rules_rounding_chk", sql`rounding in ('none','nearest','up')`),
  check("hr_deduction_rules_due_chk", sql`due_day between 1 and 31`),
]);

/** A rule turned off for one person ("Turn off for Ravi"). */
export const staffDeductionOptouts = pgTable("staff_deduction_optouts", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  userId: fk("user_id").notNull().references(() => users.id),
  ruleId: fk("rule_id").notNull().references(() => hrDeductionRules.id),
  reason: text("reason"),
  createdBy: fk("created_by").references(() => users.id),
  ...timestamps,
}, (t) => [uniqueIndex("staff_deduction_optouts_uq").on(t.userId, t.ruleId)]);

/** What each rule took on a payroll line: the government dues are summed from these. */
export const payrollLineDeductions = pgTable("payroll_line_deductions", {
  id: id(),
  businessId: fk("business_id").notNull().references(() => businesses.id),
  lineId: fk("line_id").notNull().references(() => payrollLines.id, { onDelete: "cascade" }),
  ruleId: fk("rule_id").notNull().references(() => hrDeductionRules.id),
  base: numeric("base", money).notNull(),
  employee: numeric("employee", money).notNull().default("0"),
  employer: numeric("employer", money).notNull().default("0"),
}, (t) => [
  index("payroll_line_deductions_line_idx").on(t.lineId),
  index("payroll_line_deductions_rule_idx").on(t.businessId, t.ruleId),
]);

/** `businesses.settings.hrPay`: is the salary typed for a person their gross, or their cost to the business (CTC)? */
export type HrPaySettings = { salaryIs?: "gross" | "ctc"; presetsLoaded?: string };
