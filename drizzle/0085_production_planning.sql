CREATE TABLE "production_plan_links" (
	"plan_id" bigint NOT NULL,
	"document_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"step_key" text,
	CONSTRAINT "production_plan_links_plan_id_document_id_pk" PRIMARY KEY("plan_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "production_plan_target_links" (
	"target_id" bigint NOT NULL,
	"document_line_id" bigint NOT NULL,
	"quantity" numeric(18, 4) NOT NULL,
	CONSTRAINT "production_plan_target_links_target_id_document_line_id_pk" PRIMARY KEY("target_id","document_line_id")
);
--> statement-breakpoint
CREATE TABLE "production_plan_targets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "production_plan_targets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"plan_id" bigint NOT NULL,
	"business_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"variation_id" bigint NOT NULL,
	"recipe_id" bigint,
	"quantity" numeric(18, 4) NOT NULL,
	"due_date" date,
	"source" text DEFAULT 'manual' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "production_plans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "production_plans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"location_id" bigint NOT NULL,
	"plan_no" text NOT NULL,
	"plan_date" date NOT NULL,
	"due_date" date,
	"status" text DEFAULT 'draft' NOT NULL,
	"whole_batches" boolean DEFAULT false NOT NULL,
	"make_semi_finished" boolean DEFAULT true NOT NULL,
	"notes" text,
	"snapshot" jsonb,
	"approved_by" bigint,
	"approved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "production_plan_links" ADD CONSTRAINT "production_plan_links_plan_id_production_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."production_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_links" ADD CONSTRAINT "production_plan_links_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_target_links" ADD CONSTRAINT "production_plan_target_links_target_id_production_plan_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."production_plan_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_target_links" ADD CONSTRAINT "production_plan_target_links_document_line_id_document_lines_id_fk" FOREIGN KEY ("document_line_id") REFERENCES "public"."document_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_targets" ADD CONSTRAINT "production_plan_targets_plan_id_production_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."production_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_targets" ADD CONSTRAINT "production_plan_targets_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_targets" ADD CONSTRAINT "production_plan_targets_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_targets" ADD CONSTRAINT "production_plan_targets_variation_id_variations_id_fk" FOREIGN KEY ("variation_id") REFERENCES "public"."variations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_targets" ADD CONSTRAINT "production_plan_targets_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plans" ADD CONSTRAINT "production_plans_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plans" ADD CONSTRAINT "production_plans_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plans" ADD CONSTRAINT "production_plans_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plans" ADD CONSTRAINT "production_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "production_plan_links_doc_idx" ON "production_plan_links" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "production_plan_targets_plan_idx" ON "production_plan_targets" USING btree ("plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "production_plans_no_uq" ON "production_plans" USING btree ("business_id","plan_no");--> statement-breakpoint
CREATE INDEX "production_plans_list_idx" ON "production_plans" USING btree ("business_id","status","plan_date");--> statement-breakpoint
CREATE INDEX "production_plans_open_idx" ON "production_plans" USING btree ("business_id","location_id") WHERE status in ('approved', 'in_production') and deleted_at is null;