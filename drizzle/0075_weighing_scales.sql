CREATE TABLE "scale_devices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "scale_devices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"location_id" bigint NOT NULL,
	"name" text NOT NULL,
	"section" text,
	"brand" text,
	"model" text,
	"connection" text DEFAULT 'file' NOT NULL,
	"ip_address" text,
	"port" integer,
	"folder_path" text,
	"price_group_id" bigint,
	"category_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_sent_at" timestamp with time zone,
	"last_status" text,
	"last_error" text,
	"sent_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scale_jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "scale_jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"location_id" bigint NOT NULL,
	"scale_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"mode" text DEFAULT 'all' NOT NULL,
	"payload" jsonb NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"reply" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "on_scale" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "scale_shelf_days" integer;--> statement-breakpoint
ALTER TABLE "variations" ADD COLUMN "scale_plu" text;--> statement-breakpoint
ALTER TABLE "scale_devices" ADD CONSTRAINT "scale_devices_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scale_devices" ADD CONSTRAINT "scale_devices_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scale_devices" ADD CONSTRAINT "scale_devices_price_group_id_price_groups_id_fk" FOREIGN KEY ("price_group_id") REFERENCES "public"."price_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scale_jobs" ADD CONSTRAINT "scale_jobs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scale_jobs" ADD CONSTRAINT "scale_jobs_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scale_jobs" ADD CONSTRAINT "scale_jobs_scale_id_scale_devices_id_fk" FOREIGN KEY ("scale_id") REFERENCES "public"."scale_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scale_devices_business_idx" ON "scale_devices" USING btree ("business_id","location_id");--> statement-breakpoint
CREATE INDEX "scale_jobs_status_idx" ON "scale_jobs" USING btree ("business_id","status","id") WHERE status in ('queued','sent','failed');--> statement-breakpoint
CREATE INDEX "scale_jobs_scale_idx" ON "scale_jobs" USING btree ("scale_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "variations_scale_plu_uq" ON "variations" USING btree ("business_id","scale_plu") WHERE deleted_at is null and scale_plu is not null;