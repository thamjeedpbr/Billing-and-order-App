CREATE TABLE "product_serial_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "product_serial_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"serial_id" bigint NOT NULL,
	"event" text NOT NULL,
	"document_id" bigint,
	"document_line_id" bigint,
	"from_status" text,
	"to_status" text,
	"location_id" bigint,
	"note" text,
	"user_id" bigint,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_serials" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "product_serials_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"variation_id" bigint NOT NULL,
	"serial_number" text NOT NULL,
	"serial_2" text,
	"location_id" bigint,
	"status" text DEFAULT 'in_stock' NOT NULL,
	"unit_cost" numeric(18, 4),
	"layer_id" bigint,
	"purchase_line_id" bigint,
	"sale_line_id" bigint,
	"received_at" timestamp with time zone,
	"sold_at" timestamp with time zone,
	"warranty_until" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "product_serials_status_chk" CHECK (status in ('in_stock','held','sold','returned','in_transit','rented','in_repair','damaged','lost','under_maintenance','scrapped','void'))
);
--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "shop_type" text DEFAULT 'general' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "purpose" text DEFAULT 'payment' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "ref_type" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "ref_id" bigint;--> statement-breakpoint
ALTER TABLE "product_serial_events" ADD CONSTRAINT "product_serial_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serial_events" ADD CONSTRAINT "product_serial_events_serial_id_product_serials_id_fk" FOREIGN KEY ("serial_id") REFERENCES "public"."product_serials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serial_events" ADD CONSTRAINT "product_serial_events_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serial_events" ADD CONSTRAINT "product_serial_events_document_line_id_document_lines_id_fk" FOREIGN KEY ("document_line_id") REFERENCES "public"."document_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serial_events" ADD CONSTRAINT "product_serial_events_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serial_events" ADD CONSTRAINT "product_serial_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serials" ADD CONSTRAINT "product_serials_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serials" ADD CONSTRAINT "product_serials_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serials" ADD CONSTRAINT "product_serials_variation_id_variations_id_fk" FOREIGN KEY ("variation_id") REFERENCES "public"."variations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serials" ADD CONSTRAINT "product_serials_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serials" ADD CONSTRAINT "product_serials_layer_id_stock_layers_id_fk" FOREIGN KEY ("layer_id") REFERENCES "public"."stock_layers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serials" ADD CONSTRAINT "product_serials_purchase_line_id_document_lines_id_fk" FOREIGN KEY ("purchase_line_id") REFERENCES "public"."document_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_serials" ADD CONSTRAINT "product_serials_sale_line_id_document_lines_id_fk" FOREIGN KEY ("sale_line_id") REFERENCES "public"."document_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_serial_events_serial_idx" ON "product_serial_events" USING btree ("serial_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "product_serials_number_uq" ON "product_serials" USING btree ("business_id","serial_number");--> statement-breakpoint
CREATE INDEX "product_serials_serial2_idx" ON "product_serials" USING btree ("business_id","serial_2") WHERE serial_2 is not null;--> statement-breakpoint
CREATE INDEX "product_serials_layer_idx" ON "product_serials" USING btree ("layer_id") WHERE layer_id is not null;--> statement-breakpoint
CREATE INDEX "product_serials_stock_idx" ON "product_serials" USING btree ("business_id","variation_id","location_id","status");--> statement-breakpoint
CREATE INDEX "payments_ref_idx" ON "payments" USING btree ("ref_type","ref_id") WHERE ref_type is not null;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_purpose_chk" CHECK (purpose in ('payment','deposit'));