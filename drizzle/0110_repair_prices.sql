CREATE TABLE "repair_brands" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_brands_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"seed_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "repair_charge_types" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_charge_types_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"on_new_jobs" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "repair_model_charges" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_model_charges_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"model_id" bigint NOT NULL,
	"charge_type_id" bigint NOT NULL,
	"price_group_id" bigint,
	"amount" numeric(18, 4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "repair_models" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_models_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"brand_id" bigint NOT NULL,
	"category" text NOT NULL,
	"name" text NOT NULL,
	"seed_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "repair_brands" ADD CONSTRAINT "repair_brands_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_charge_types" ADD CONSTRAINT "repair_charge_types_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_model_charges" ADD CONSTRAINT "repair_model_charges_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_model_charges" ADD CONSTRAINT "repair_model_charges_model_id_repair_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."repair_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_model_charges" ADD CONSTRAINT "repair_model_charges_charge_type_id_repair_charge_types_id_fk" FOREIGN KEY ("charge_type_id") REFERENCES "public"."repair_charge_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_model_charges" ADD CONSTRAINT "repair_model_charges_price_group_id_price_groups_id_fk" FOREIGN KEY ("price_group_id") REFERENCES "public"."price_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_models" ADD CONSTRAINT "repair_models_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_models" ADD CONSTRAINT "repair_models_brand_id_repair_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."repair_brands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_brands_name_uq" ON "repair_brands" USING btree ("business_id",lower("name")) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_brands_seed_uq" ON "repair_brands" USING btree ("business_id","seed_key");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_charge_types_name_uq" ON "repair_charge_types" USING btree ("business_id",lower("name")) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_model_charges_uq" ON "repair_model_charges" USING btree ("model_id","charge_type_id",coalesce("price_group_id", 0));--> statement-breakpoint
CREATE INDEX "repair_model_charges_business_idx" ON "repair_model_charges" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_models_name_uq" ON "repair_models" USING btree ("brand_id","category",lower("name")) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_models_seed_uq" ON "repair_models" USING btree ("business_id","seed_key");--> statement-breakpoint
CREATE INDEX "repair_models_list_idx" ON "repair_models" USING btree ("business_id","category");