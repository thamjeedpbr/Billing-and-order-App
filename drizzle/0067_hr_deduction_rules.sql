CREATE TABLE "hr_deduction_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hr_deduction_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"short_name" text,
	"base_parts" text[] DEFAULT '{basic}'::text[] NOT NULL,
	"method" text DEFAULT 'percent' NOT NULL,
	"employee_pct" numeric(8, 4) DEFAULT '0' NOT NULL,
	"employer_pct" numeric(8, 4) DEFAULT '0' NOT NULL,
	"employee_fixed" numeric(18, 4) DEFAULT '0' NOT NULL,
	"employer_fixed" numeric(18, 4) DEFAULT '0' NOT NULL,
	"slabs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"base_min" numeric(18, 4),
	"base_max" numeric(18, 4),
	"rounding" text DEFAULT 'nearest' NOT NULL,
	"conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"starts_on" date,
	"ends_on" date,
	"active" boolean DEFAULT true NOT NULL,
	"payable_ledger_id" bigint,
	"employer_category_id" bigint,
	"due_day" integer DEFAULT 15 NOT NULL,
	"preset" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "hr_deduction_rules_method_chk" CHECK (method in ('percent','fixed','slab')),
	CONSTRAINT "hr_deduction_rules_rounding_chk" CHECK (rounding in ('none','nearest','up')),
	CONSTRAINT "hr_deduction_rules_due_chk" CHECK (due_day between 1 and 31)
);
--> statement-breakpoint
CREATE TABLE "payroll_line_deductions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payroll_line_deductions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"line_id" bigint NOT NULL,
	"rule_id" bigint NOT NULL,
	"base" numeric(18, 4) NOT NULL,
	"employee" numeric(18, 4) DEFAULT '0' NOT NULL,
	"employer" numeric(18, 4) DEFAULT '0' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_deduction_optouts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "staff_deduction_optouts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"rule_id" bigint NOT NULL,
	"reason" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD COLUMN "statutory" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD COLUMN "employer" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "hr_deduction_rules" ADD CONSTRAINT "hr_deduction_rules_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_deduction_rules" ADD CONSTRAINT "hr_deduction_rules_payable_ledger_id_ledgers_id_fk" FOREIGN KEY ("payable_ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_deduction_rules" ADD CONSTRAINT "hr_deduction_rules_employer_category_id_expense_categories_id_fk" FOREIGN KEY ("employer_category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_line_deductions" ADD CONSTRAINT "payroll_line_deductions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_line_deductions" ADD CONSTRAINT "payroll_line_deductions_line_id_payroll_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."payroll_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_line_deductions" ADD CONSTRAINT "payroll_line_deductions_rule_id_hr_deduction_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."hr_deduction_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_deduction_optouts" ADD CONSTRAINT "staff_deduction_optouts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_deduction_optouts" ADD CONSTRAINT "staff_deduction_optouts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_deduction_optouts" ADD CONSTRAINT "staff_deduction_optouts_rule_id_hr_deduction_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."hr_deduction_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_deduction_optouts" ADD CONSTRAINT "staff_deduction_optouts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hr_deduction_rules_business_idx" ON "hr_deduction_rules" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_deduction_rules_name_uq" ON "hr_deduction_rules" USING btree ("business_id",lower("name")) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "payroll_line_deductions_line_idx" ON "payroll_line_deductions" USING btree ("line_id");--> statement-breakpoint
CREATE INDEX "payroll_line_deductions_rule_idx" ON "payroll_line_deductions" USING btree ("business_id","rule_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_deduction_optouts_uq" ON "staff_deduction_optouts" USING btree ("user_id","rule_id");