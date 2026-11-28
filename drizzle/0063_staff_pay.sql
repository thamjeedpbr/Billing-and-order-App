CREATE TABLE "hr_benefit_types" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hr_benefit_types_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"calc" text DEFAULT 'fixed' NOT NULL,
	"every_months" integer,
	"remind_days" integer DEFAULT 30 NOT NULL,
	"expense_category_id" bigint,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "hr_benefit_types_kind_chk" CHECK (kind in ('allowance','entitlement','cover')),
	CONSTRAINT "hr_benefit_types_calc_chk" CHECK (calc in ('fixed','percent_of_basic')),
	CONSTRAINT "hr_benefit_types_every_chk" CHECK (every_months is null or every_months between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "payroll_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payroll_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"run_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"period_from" date NOT NULL,
	"basis" text NOT NULL,
	"rate" numeric(18, 4) NOT NULL,
	"units" numeric(18, 4) NOT NULL,
	"unpaid_days" numeric(18, 4) DEFAULT '0' NOT NULL,
	"overtime_hours" numeric(18, 4) DEFAULT '0' NOT NULL,
	"gross" numeric(18, 4) NOT NULL,
	"deductions" numeric(18, 4) DEFAULT '0' NOT NULL,
	"advance_recovery" numeric(18, 4) DEFAULT '0' NOT NULL,
	"net" numeric(18, 4) NOT NULL,
	"breakdown" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expense_document_id" bigint,
	"notes" text,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "payroll_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payroll_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"location_id" bigint,
	"run_no" text NOT NULL,
	"cycle" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"pay_date" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"notes" text,
	"created_by" bigint,
	"approved_by" bigint,
	"approved_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "payroll_runs_status_chk" CHECK (status in ('draft','approved','paid','cancelled')),
	CONSTRAINT "payroll_runs_period_chk" CHECK (period_to >= period_from)
);
--> statement-breakpoint
CREATE TABLE "staff_benefit_uses" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "staff_benefit_uses_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"staff_benefit_id" bigint NOT NULL,
	"used_on" date NOT NULL,
	"amount" numeric(18, 4),
	"expense_document_id" bigint,
	"notes" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "staff_benefits" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "staff_benefits_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"benefit_type_id" bigint NOT NULL,
	"amount" numeric(18, 4),
	"provider" text,
	"policy_no" text,
	"cover_amount" numeric(18, 4),
	"starts_on" date,
	"ends_on" date,
	"next_due_on" date,
	"active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"notified" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "staff_pay" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "staff_pay_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"effective_from" date NOT NULL,
	"basis" text NOT NULL,
	"rate" numeric(18, 4) NOT NULL,
	"pay_cycle" text DEFAULT 'monthly' NOT NULL,
	"hours_per_day" numeric(6, 2) DEFAULT '8' NOT NULL,
	"day_rule" text DEFAULT 'calendar' NOT NULL,
	"overtime_rate" numeric(18, 4),
	"advance_recovery" numeric(18, 4),
	"salary_category_id" bigint,
	"notes" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "staff_pay_basis_chk" CHECK (basis in ('hourly','daily','weekly','monthly','yearly')),
	CONSTRAINT "staff_pay_cycle_chk" CHECK (pay_cycle in ('weekly','fortnightly','monthly','yearly')),
	CONSTRAINT "staff_pay_rule_chk" CHECK (day_rule in ('calendar','fixed_30')),
	CONSTRAINT "staff_pay_rate_chk" CHECK (rate >= 0)
);
--> statement-breakpoint
CREATE TABLE "staff_pay_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "staff_pay_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"amount" numeric(18, 4) NOT NULL,
	"starts_on" date,
	"ends_on" date,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "staff_pay_items_kind_chk" CHECK (kind in ('earning','deduction')),
	CONSTRAINT "staff_pay_items_amount_chk" CHECK (amount > 0)
);
--> statement-breakpoint
ALTER TABLE "hr_benefit_types" ADD CONSTRAINT "hr_benefit_types_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_benefit_types" ADD CONSTRAINT "hr_benefit_types_expense_category_id_expense_categories_id_fk" FOREIGN KEY ("expense_category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_expense_document_id_documents_id_fk" FOREIGN KEY ("expense_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_benefit_uses" ADD CONSTRAINT "staff_benefit_uses_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_benefit_uses" ADD CONSTRAINT "staff_benefit_uses_staff_benefit_id_staff_benefits_id_fk" FOREIGN KEY ("staff_benefit_id") REFERENCES "public"."staff_benefits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_benefit_uses" ADD CONSTRAINT "staff_benefit_uses_expense_document_id_documents_id_fk" FOREIGN KEY ("expense_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_benefit_uses" ADD CONSTRAINT "staff_benefit_uses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_benefits" ADD CONSTRAINT "staff_benefits_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_benefits" ADD CONSTRAINT "staff_benefits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_benefits" ADD CONSTRAINT "staff_benefits_benefit_type_id_hr_benefit_types_id_fk" FOREIGN KEY ("benefit_type_id") REFERENCES "public"."hr_benefit_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_benefits" ADD CONSTRAINT "staff_benefits_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_pay" ADD CONSTRAINT "staff_pay_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_pay" ADD CONSTRAINT "staff_pay_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_pay" ADD CONSTRAINT "staff_pay_salary_category_id_expense_categories_id_fk" FOREIGN KEY ("salary_category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_pay" ADD CONSTRAINT "staff_pay_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_pay_items" ADD CONSTRAINT "staff_pay_items_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_pay_items" ADD CONSTRAINT "staff_pay_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_pay_items" ADD CONSTRAINT "staff_pay_items_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_benefit_types_name_uq" ON "hr_benefit_types" USING btree ("business_id",lower("name")) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "payroll_lines_run_idx" ON "payroll_lines" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_lines_once_uq" ON "payroll_lines" USING btree ("business_id","user_id","period_from") WHERE cancelled_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_runs_no_uq" ON "payroll_runs" USING btree ("business_id","run_no");--> statement-breakpoint
CREATE INDEX "payroll_runs_period_idx" ON "payroll_runs" USING btree ("business_id","period_from");--> statement-breakpoint
CREATE INDEX "staff_benefit_uses_benefit_idx" ON "staff_benefit_uses" USING btree ("staff_benefit_id");--> statement-breakpoint
CREATE INDEX "staff_benefits_user_idx" ON "staff_benefits" USING btree ("business_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_pay_from_uq" ON "staff_pay" USING btree ("business_id","user_id","effective_from");--> statement-breakpoint
CREATE INDEX "staff_pay_items_user_idx" ON "staff_pay_items" USING btree ("business_id","user_id");