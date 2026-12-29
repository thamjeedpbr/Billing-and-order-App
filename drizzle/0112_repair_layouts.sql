CREATE TABLE "repair_layout_choices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_layout_choices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"location_id" bigint,
	"layout_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "repair_layout_versions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_layout_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"layout_id" bigint NOT NULL,
	"version" integer NOT NULL,
	"design" jsonb NOT NULL,
	"saved_by" bigint,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repair_layouts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_layouts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"design" jsonb NOT NULL,
	"scan" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "repair_layout_choices" ADD CONSTRAINT "repair_layout_choices_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_layout_choices" ADD CONSTRAINT "repair_layout_choices_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_layout_choices" ADD CONSTRAINT "repair_layout_choices_layout_id_repair_layouts_id_fk" FOREIGN KEY ("layout_id") REFERENCES "public"."repair_layouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_layout_versions" ADD CONSTRAINT "repair_layout_versions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_layout_versions" ADD CONSTRAINT "repair_layout_versions_layout_id_repair_layouts_id_fk" FOREIGN KEY ("layout_id") REFERENCES "public"."repair_layouts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_layouts" ADD CONSTRAINT "repair_layouts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_layout_choices_uq" ON "repair_layout_choices" USING btree ("business_id","kind",coalesce("location_id", 0));--> statement-breakpoint
CREATE INDEX "repair_layout_versions_layout_idx" ON "repair_layout_versions" USING btree ("layout_id","version");--> statement-breakpoint
CREATE INDEX "repair_layouts_business_idx" ON "repair_layouts" USING btree ("business_id","kind");