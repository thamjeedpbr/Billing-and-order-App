CREATE TABLE "rental_addons" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rental_addons_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"product_id" bigint,
	"name" text NOT NULL,
	"description" text,
	"pricing" text DEFAULT 'flat' NOT NULL,
	"flat_price" numeric(18, 4),
	"tier_prices" jsonb,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "rental_addon_pricing_chk" CHECK (pricing in ('free','flat','tier'))
);
--> statement-breakpoint
CREATE TABLE "rental_interim_bills" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rental_interim_bills_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"rental_id" bigint NOT NULL,
	"document_id" bigint NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"amount" numeric(18, 4) NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rental_order_addons" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rental_order_addons_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"rental_id" bigint NOT NULL,
	"addon_id" bigint,
	"product_id" bigint,
	"name" text NOT NULL,
	"pricing" text NOT NULL,
	"unit_price" numeric(18, 4) NOT NULL,
	"qty" numeric(18, 4) NOT NULL,
	"amount" numeric(18, 4) NOT NULL,
	"qty_returned" numeric(18, 4),
	"return_condition" text,
	"charge" numeric(18, 4) DEFAULT '0' NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "serial_holds" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "serial_holds_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"serial_id" bigint NOT NULL,
	"kind" text DEFAULT 'maintenance' NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone,
	"reason" text,
	"released_at" timestamp with time zone,
	"released_by" bigint,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "used_margin_lines" (
	"document_line_id" bigint PRIMARY KEY NOT NULL,
	"business_id" bigint NOT NULL,
	"document_id" bigint NOT NULL,
	"serial_id" bigint,
	"buy_price" numeric(18, 4) NOT NULL,
	"sale_price" numeric(18, 4) NOT NULL,
	"margin" numeric(18, 4) NOT NULL,
	"taxable" numeric(18, 4) NOT NULL,
	"tax" numeric(18, 4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rental_bookings" ADD COLUMN "swapped_to_booking_id" bigint;--> statement-breakpoint
ALTER TABLE "rental_bookings" ADD COLUMN "bad_qty" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "rental_bookings" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "rental_lines" ADD COLUMN "billed_rent" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "rental_lines" ADD COLUMN "billed_insurance" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD COLUMN "billed_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD COLUMN "quote_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD COLUMN "quote_accepted_name" text;--> statement-breakpoint
ALTER TABLE "rental_addons" ADD CONSTRAINT "rental_addons_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_addons" ADD CONSTRAINT "rental_addons_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_interim_bills" ADD CONSTRAINT "rental_interim_bills_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_interim_bills" ADD CONSTRAINT "rental_interim_bills_rental_id_rental_orders_id_fk" FOREIGN KEY ("rental_id") REFERENCES "public"."rental_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_interim_bills" ADD CONSTRAINT "rental_interim_bills_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_interim_bills" ADD CONSTRAINT "rental_interim_bills_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_order_addons" ADD CONSTRAINT "rental_order_addons_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_order_addons" ADD CONSTRAINT "rental_order_addons_rental_id_rental_orders_id_fk" FOREIGN KEY ("rental_id") REFERENCES "public"."rental_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_order_addons" ADD CONSTRAINT "rental_order_addons_addon_id_rental_addons_id_fk" FOREIGN KEY ("addon_id") REFERENCES "public"."rental_addons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_order_addons" ADD CONSTRAINT "rental_order_addons_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_order_addons" ADD CONSTRAINT "rental_order_addons_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "serial_holds" ADD CONSTRAINT "serial_holds_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "serial_holds" ADD CONSTRAINT "serial_holds_serial_id_product_serials_id_fk" FOREIGN KEY ("serial_id") REFERENCES "public"."product_serials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "serial_holds" ADD CONSTRAINT "serial_holds_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "serial_holds" ADD CONSTRAINT "serial_holds_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "used_margin_lines" ADD CONSTRAINT "used_margin_lines_document_line_id_document_lines_id_fk" FOREIGN KEY ("document_line_id") REFERENCES "public"."document_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "used_margin_lines" ADD CONSTRAINT "used_margin_lines_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "used_margin_lines" ADD CONSTRAINT "used_margin_lines_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "used_margin_lines" ADD CONSTRAINT "used_margin_lines_serial_id_product_serials_id_fk" FOREIGN KEY ("serial_id") REFERENCES "public"."product_serials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rental_addons_biz_idx" ON "rental_addons" USING btree ("business_id","product_id");--> statement-breakpoint
CREATE INDEX "rental_interim_bills_rental_idx" ON "rental_interim_bills" USING btree ("rental_id");--> statement-breakpoint
CREATE INDEX "rental_order_addons_rental_idx" ON "rental_order_addons" USING btree ("rental_id");--> statement-breakpoint
CREATE INDEX "serial_holds_serial_idx" ON "serial_holds" USING btree ("serial_id","start_at") WHERE released_at is null;--> statement-breakpoint
CREATE INDEX "used_margin_lines_doc_idx" ON "used_margin_lines" USING btree ("business_id","document_id");