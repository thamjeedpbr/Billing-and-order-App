CREATE TABLE "hr_departments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hr_departments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "hr_designations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hr_designations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "hr_document_types" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hr_document_types_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"has_expiry" boolean DEFAULT true NOT NULL,
	"remind_days" integer DEFAULT 30 NOT NULL,
	"is_required" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "hr_document_types_remind_chk" CHECK (remind_days between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "staff_documents" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "staff_documents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"document_type_id" bigint NOT NULL,
	"number" text,
	"issued_on" date,
	"expires_on" date,
	"issued_by" text,
	"remind_days" integer,
	"status" text DEFAULT 'current' NOT NULL,
	"replaced_by_id" bigint,
	"expense_document_id" bigint,
	"notes" text,
	"notified" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "staff_documents_status_chk" CHECK (status in ('current','replaced','cancelled')),
	CONSTRAINT "staff_documents_remind_chk" CHECK (remind_days is null or remind_days between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "staff_profiles" (
	"user_id" bigint NOT NULL,
	"business_id" bigint NOT NULL,
	"employee_code" text,
	"designation_id" bigint,
	"department_id" bigint,
	"location_id" bigint,
	"employment_type" text DEFAULT 'permanent' NOT NULL,
	"joined_on" date,
	"probation_ends_on" date,
	"contract_ends_on" date,
	"status" text DEFAULT 'active' NOT NULL,
	"left_on" date,
	"leaving_reason" text,
	"date_of_birth" date,
	"gender" text,
	"nationality" text,
	"address" text,
	"emergency_name" text,
	"emergency_phone" text,
	"bank_name" text,
	"bank_account_name" text,
	"bank_account_no" text,
	"bank_iban" text,
	"bank_ifsc" text,
	"notes" text,
	"notified" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "staff_profiles_user_id_pk" PRIMARY KEY("user_id"),
	CONSTRAINT "staff_profiles_type_chk" CHECK (employment_type in ('permanent','temporary','contract','probation','part_time')),
	CONSTRAINT "staff_profiles_status_chk" CHECK (status in ('active','on_leave','resigned','terminated','absconded'))
);
--> statement-breakpoint
CREATE TABLE "staff_reminders" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "staff_reminders_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"user_id" bigint,
	"title" text NOT NULL,
	"due_on" date NOT NULL,
	"remind_days" integer DEFAULT 7 NOT NULL,
	"repeat_months" integer,
	"done_at" timestamp with time zone,
	"done_by" bigint,
	"notes" text,
	"notified" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "staff_reminders_remind_chk" CHECK (remind_days between 0 and 365),
	CONSTRAINT "staff_reminders_repeat_chk" CHECK (repeat_months is null or repeat_months between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "auth_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "hr_departments" ADD CONSTRAINT "hr_departments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_designations" ADD CONSTRAINT "hr_designations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_document_types" ADD CONSTRAINT "hr_document_types_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_documents" ADD CONSTRAINT "staff_documents_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_documents" ADD CONSTRAINT "staff_documents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_documents" ADD CONSTRAINT "staff_documents_document_type_id_hr_document_types_id_fk" FOREIGN KEY ("document_type_id") REFERENCES "public"."hr_document_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_documents" ADD CONSTRAINT "staff_documents_expense_document_id_documents_id_fk" FOREIGN KEY ("expense_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_documents" ADD CONSTRAINT "staff_documents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_designation_id_hr_designations_id_fk" FOREIGN KEY ("designation_id") REFERENCES "public"."hr_designations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_department_id_hr_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."hr_departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_reminders" ADD CONSTRAINT "staff_reminders_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_reminders" ADD CONSTRAINT "staff_reminders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_reminders" ADD CONSTRAINT "staff_reminders_done_by_users_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_reminders" ADD CONSTRAINT "staff_reminders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_departments_name_uq" ON "hr_departments" USING btree ("business_id",lower("name")) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_designations_name_uq" ON "hr_designations" USING btree ("business_id",lower("name")) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_document_types_name_uq" ON "hr_document_types" USING btree ("business_id",lower("name")) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "staff_documents_user_idx" ON "staff_documents" USING btree ("business_id","user_id","status");--> statement-breakpoint
CREATE INDEX "staff_documents_expiry_idx" ON "staff_documents" USING btree ("business_id","expires_on") WHERE status = 'current';--> statement-breakpoint
CREATE UNIQUE INDEX "staff_profiles_code_uq" ON "staff_profiles" USING btree ("business_id","employee_code") WHERE employee_code is not null;--> statement-breakpoint
CREATE INDEX "staff_profiles_business_idx" ON "staff_profiles" USING btree ("business_id","status");--> statement-breakpoint
CREATE INDEX "staff_reminders_due_idx" ON "staff_reminders" USING btree ("business_id","due_on") WHERE done_at is null and deleted_at is null;