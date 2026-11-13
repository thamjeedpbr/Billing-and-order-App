CREATE TABLE "repair_line_costs" (
	"document_line_id" bigint PRIMARY KEY NOT NULL,
	"business_id" bigint NOT NULL,
	"job_id" bigint NOT NULL,
	"unit_cost" numeric(18, 4) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repair_line_warranties" (
	"document_line_id" bigint PRIMARY KEY NOT NULL,
	"business_id" bigint NOT NULL,
	"job_id" bigint NOT NULL,
	"warranty_days" integer NOT NULL,
	"warranty_until" date
);
--> statement-breakpoint
CREATE TABLE "label_templates" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "label_templates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"media" text DEFAULT 'sheet' NOT NULL,
	"page_w_mm" numeric(7, 2) DEFAULT '210' NOT NULL,
	"page_h_mm" numeric(7, 2) DEFAULT '297' NOT NULL,
	"label_w_mm" numeric(7, 2) NOT NULL,
	"label_h_mm" numeric(7, 2) NOT NULL,
	"across" smallint DEFAULT 1 NOT NULL,
	"rows_per_page" smallint DEFAULT 1 NOT NULL,
	"top_mm" numeric(7, 2) DEFAULT '0' NOT NULL,
	"left_mm" numeric(7, 2) DEFAULT '0' NOT NULL,
	"col_gap_mm" numeric(7, 2) DEFAULT '0' NOT NULL,
	"row_gap_mm" numeric(7, 2) DEFAULT '0' NOT NULL,
	"roll_gap_mm" numeric(7, 2) DEFAULT '2' NOT NULL,
	"roll_mark" text DEFAULT 'gap' NOT NULL,
	"barcode_type" text DEFAULT 'C128' NOT NULL,
	"show_code_text" boolean DEFAULT true NOT NULL,
	"price_mode" text DEFAULT 'inc' NOT NULL,
	"custom_text" text,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "commission_rules" DROP CONSTRAINT "commission_rules_basis_chk";--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "id_type" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "id_number" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "id_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "id_verified_by" bigint;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "rent_tax_category_id" bigint;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "rent_tax_inclusive" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "rental_insurance_terms" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "commission_agent_id" bigint;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "dpi" smallint DEFAULT 203 NOT NULL;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "darkness" smallint DEFAULT 8 NOT NULL;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "speed" smallint DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "offset_x_mm" numeric(6, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "offset_y_mm" numeric(6, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "printers" ADD COLUMN "label_gap_mm" numeric(6, 2);--> statement-breakpoint
ALTER TABLE "rental_lines" ADD COLUMN "pricing_mode" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "rental_lines" ADD COLUMN "insurance_terms" text;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD COLUMN "commission_agent_id" bigint;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD COLUMN "insurance_terms" text;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "discount_type" text;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "discount_value" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "wa_updates" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "intake_warranty" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "intake_warranty_note" text;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "intake_warranty_until" date;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "warranty_note" text;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "warranty_kind" text;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "is_resolved" boolean;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD COLUMN "used_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_line_costs" ADD CONSTRAINT "repair_line_costs_document_line_id_document_lines_id_fk" FOREIGN KEY ("document_line_id") REFERENCES "public"."document_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_line_costs" ADD CONSTRAINT "repair_line_costs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_line_costs" ADD CONSTRAINT "repair_line_costs_job_id_repair_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."repair_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_line_warranties" ADD CONSTRAINT "repair_line_warranties_document_line_id_document_lines_id_fk" FOREIGN KEY ("document_line_id") REFERENCES "public"."document_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_line_warranties" ADD CONSTRAINT "repair_line_warranties_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_line_warranties" ADD CONSTRAINT "repair_line_warranties_job_id_repair_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."repair_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "label_templates" ADD CONSTRAINT "label_templates_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "repair_line_costs_job_idx" ON "repair_line_costs" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE INDEX "repair_line_warranties_job_idx" ON "repair_line_warranties" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "label_templates_name_uq" ON "label_templates" USING btree ("business_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "label_templates_default_uq" ON "label_templates" USING btree ("business_id") WHERE is_default;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_id_verified_by_users_id_fk" FOREIGN KEY ("id_verified_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_rent_tax_category_id_tax_categories_id_fk" FOREIGN KEY ("rent_tax_category_id") REFERENCES "public"."tax_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_commission_agent_id_users_id_fk" FOREIGN KEY ("commission_agent_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_commission_agent_id_users_id_fk" FOREIGN KEY ("commission_agent_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Hand-written: one product per barcode in a shop. Blank barcodes become NULL, spaces are trimmed, and where a shop
-- holds the same barcode twice the oldest variation keeps it; the others are cleared and logged to audit_logs
-- (entity 'variation', action 'barcode_cleared') so the index below cannot fail on existing data.
UPDATE "variations" SET "barcode" = NULL WHERE "barcode" IS NOT NULL AND btrim("barcode") = '';--> statement-breakpoint
UPDATE "variations" SET "barcode" = btrim("barcode") WHERE "barcode" IS NOT NULL AND "barcode" <> btrim("barcode");--> statement-breakpoint
WITH dup AS (
  SELECT id, business_id, barcode,
         row_number() OVER (PARTITION BY business_id, barcode ORDER BY id) AS rn,
         first_value(id) OVER (PARTITION BY business_id, barcode ORDER BY id) AS keeper
  FROM "variations" WHERE deleted_at IS NULL AND barcode IS NOT NULL AND barcode <> ''
), logged AS (
  INSERT INTO "audit_logs" (business_id, entity, entity_id, action, changes)
  SELECT business_id, 'variation', id, 'barcode_cleared', jsonb_build_object('barcode', barcode, 'keptOnVariationId', keeper, 'reason', 'duplicate barcode before variations_barcode_uq')
  FROM dup WHERE rn > 1
  RETURNING entity_id
)
UPDATE "variations" v SET "barcode" = NULL FROM dup WHERE dup.id = v.id AND dup.rn > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "variations_barcode_uq" ON "variations" USING btree ("business_id","barcode") WHERE deleted_at is null and barcode is not null and barcode <> '';--> statement-breakpoint
CREATE INDEX "repair_jobs_warranty_idx" ON "repair_jobs" USING btree ("business_id","warranty_until") WHERE deleted_at is null and warranty_until is not null;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_discount_chk" CHECK (discount_type is null or discount_type in ('fixed','percentage'));--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_warranty_kind_chk" CHECK (warranty_kind is null or warranty_kind in ('repair','product'));--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_basis_chk" CHECK (basis in ('order_total','bill_total','profit','labour','order_paid'));