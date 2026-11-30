CREATE TABLE "deduction_starter_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "deduction_starter_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"country_code" text NOT NULL,
	"key" text NOT NULL,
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
	"payable_name" text NOT NULL,
	"employer_head_name" text,
	"due_day" integer DEFAULT 15 NOT NULL,
	"on_when_loaded" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "deduction_starter_rules_method_chk" CHECK (method in ('percent','fixed','slab')),
	CONSTRAINT "deduction_starter_rules_rounding_chk" CHECK (rounding in ('none','nearest','up')),
	CONSTRAINT "deduction_starter_rules_due_chk" CHECK (due_day between 1 and 31)
);
--> statement-breakpoint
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
CREATE UNIQUE INDEX "deduction_starter_rules_key_uq" ON "deduction_starter_rules" USING btree ("key");--> statement-breakpoint
CREATE INDEX "deduction_starter_rules_country_idx" ON "deduction_starter_rules" USING btree ("country_code");--> statement-breakpoint
CREATE INDEX "hr_deduction_rules_business_idx" ON "hr_deduction_rules" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_deduction_rules_name_uq" ON "hr_deduction_rules" USING btree ("business_id",lower("name")) WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "payroll_line_deductions_line_idx" ON "payroll_line_deductions" USING btree ("line_id");--> statement-breakpoint
CREATE INDEX "payroll_line_deductions_rule_idx" ON "payroll_line_deductions" USING btree ("business_id","rule_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_deduction_optouts_uq" ON "staff_deduction_optouts" USING btree ("user_id","rule_id");--> statement-breakpoint
INSERT INTO "deduction_starter_rules" ("country_code","key","name","short_name","base_parts","method","employee_pct","employer_pct","slabs","base_min","base_max","rounding","conditions","payable_name","employer_head_name","due_day","on_when_loaded","sort_order") VALUES
('IN','in_pf','Provident Fund','PF','{basic,"named:dearness|da"}','percent',12,12,'[]',NULL,15000,'nearest','[]','PF payable','PF — business share',15,true,0),
('IN','in_esi','Employees'' State Insurance','ESI','{basic,all_allowances,overtime,extras}','percent',0.75,3.25,'[]',NULL,NULL,'up','[{"field":"gross","op":"lte","value":21000}]','ESI payable','ESI — business share',15,true,1),
('IN','in_pt_ka','Professional tax','Prof. tax','{basic,all_allowances,overtime,extras}','slab',0,0,'[{"from":0,"to":24999.99,"amount":0},{"from":25000,"to":null,"amount":200}]',NULL,NULL,'nearest','[]','Professional tax payable',NULL,20,true,2),
('SA','sa_gosi_saudi','GOSI — Saudi nationals','GOSI','{basic,"named:hous|hra|accommodation|rent"}','percent',9.75,11.75,'[]',1500,45000,'none','[{"field":"nationality","op":"is","value":["SA"]}]','GOSI payable','GOSI — business share',15,true,0),
('SA','sa_gosi_other','GOSI — other nationalities','GOSI','{basic,"named:hous|hra|accommodation|rent"}','percent',0,2,'[]',1500,45000,'none','[{"field":"nationality","op":"is_not","value":["SA"]}]','GOSI payable','GOSI — business share',15,true,1),
('AE','ae_gpssa','GPSSA pension — UAE nationals','GPSSA','{basic,"named:hous|hra|accommodation|rent"}','percent',11,12.5,'[]',NULL,NULL,'none','[{"field":"nationality","op":"is","value":["AE"]}]','GPSSA payable','GPSSA — business share',15,false,0)
ON CONFLICT ("key") DO NOTHING;
