CREATE TABLE "loyalty_entries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "loyalty_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"contact_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"points" numeric(18, 4) NOT NULL,
	"value" numeric(18, 4),
	"source_type" text,
	"source_id" bigint,
	"base_amount" numeric(18, 4),
	"rate_snapshot" jsonb,
	"entry_date" date NOT NULL,
	"note" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_entries_kind_chk" CHECK (kind in ('earn','redeem','to_wallet','adjust','expire'))
);
--> statement-breakpoint
CREATE TABLE "loyalty_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "loyalty_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"category_id" bigint NOT NULL,
	"sub_category_id" bigint,
	"earn_points" numeric(18, 4) NOT NULL,
	"earn_per" numeric(18, 4) NOT NULL,
	"mode" text DEFAULT 'replace' NOT NULL,
	"valid_from" date,
	"valid_to" date,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deactivated_at" timestamp with time zone,
	CONSTRAINT "loyalty_rules_mode_chk" CHECK (mode in ('replace','extra')),
	CONSTRAINT "loyalty_rules_rate_chk" CHECK (earn_points >= 0 and earn_per > 0),
	CONSTRAINT "loyalty_rules_dates_chk" CHECK (valid_from is null or valid_to is null or valid_from <= valid_to)
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "loyalty_member" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty_entries" ADD CONSTRAINT "loyalty_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_entries" ADD CONSTRAINT "loyalty_entries_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_entries" ADD CONSTRAINT "loyalty_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_rules" ADD CONSTRAINT "loyalty_rules_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_rules" ADD CONSTRAINT "loyalty_rules_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_rules" ADD CONSTRAINT "loyalty_rules_sub_category_id_categories_id_fk" FOREIGN KEY ("sub_category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_rules" ADD CONSTRAINT "loyalty_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loyalty_entries_contact_idx" ON "loyalty_entries" USING btree ("business_id","contact_id","entry_date");--> statement-breakpoint
CREATE INDEX "loyalty_entries_source_idx" ON "loyalty_entries" USING btree ("business_id","source_type","source_id");--> statement-breakpoint
CREATE INDEX "loyalty_rules_business_idx" ON "loyalty_rules" USING btree ("business_id","is_active");