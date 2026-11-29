CREATE TABLE "hr_eos_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hr_eos_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"rule" text NOT NULL,
	"tiers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resign" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"min_years" numeric(6, 2) DEFAULT '0' NOT NULL,
	"day_divisor" numeric(8, 4) DEFAULT '30' NOT NULL,
	"completed_years" boolean DEFAULT false NOT NULL,
	"cap_months" numeric(6, 2),
	"cap_amount" numeric(18, 4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "staff_settlements" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "staff_settlements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"settlement_no" text NOT NULL,
	"user_id" bigint NOT NULL,
	"joined_on" date,
	"last_day" date NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"wage" numeric(18, 4) DEFAULT '0' NOT NULL,
	"salary_from" date,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"total" numeric(18, 4) DEFAULT '0' NOT NULL,
	"payroll_run_id" bigint,
	"location_id" bigint,
	"notes" text,
	"approved_by" bigint,
	"approved_at" timestamp with time zone,
	"created_by" bigint,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "staff_settlements_status_chk" CHECK (status in ('draft','approved','paid','cancelled')),
	CONSTRAINT "staff_settlements_reason_chk" CHECK (reason in ('resigned','terminated','contract_end'))
);
--> statement-breakpoint
ALTER TABLE "hr_benefit_types" ADD COLUMN "in_eos" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "hr_leave_types" ADD COLUMN "encash" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "hr_eos_rules" ADD CONSTRAINT "hr_eos_rules_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_settlements" ADD CONSTRAINT "staff_settlements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_settlements" ADD CONSTRAINT "staff_settlements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_settlements" ADD CONSTRAINT "staff_settlements_payroll_run_id_payroll_runs_id_fk" FOREIGN KEY ("payroll_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_settlements" ADD CONSTRAINT "staff_settlements_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_settlements" ADD CONSTRAINT "staff_settlements_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_settlements" ADD CONSTRAINT "staff_settlements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_eos_rules_business_uq" ON "hr_eos_rules" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_settlements_no_uq" ON "staff_settlements" USING btree ("business_id","settlement_no");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_settlements_open_uq" ON "staff_settlements" USING btree ("business_id","user_id") WHERE status <> 'cancelled';