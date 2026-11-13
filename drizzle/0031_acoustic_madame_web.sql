CREATE TABLE "rental_bookings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rental_bookings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"rental_id" bigint NOT NULL,
	"rental_line_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"serial_id" bigint,
	"qty" numeric(18, 4) DEFAULT '1' NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"handed_over_at" timestamp with time zone,
	"returned_at" timestamp with time zone,
	"return_condition" text,
	"late_fee" numeric(18, 4) DEFAULT '0' NOT NULL,
	"late_fee_waived_by" bigint,
	CONSTRAINT "rental_booking_status_chk" CHECK (status in ('held','out','returned','cancelled','swapped'))
);
--> statement-breakpoint
CREATE TABLE "rental_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rental_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"rental_id" bigint NOT NULL,
	"event" text NOT NULL,
	"note" text,
	"amount" numeric(18, 4),
	"user_id" bigint,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rental_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rental_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"rental_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"qty" numeric(18, 4) NOT NULL,
	"serial_id" bigint,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"pricing_breakdown" jsonb NOT NULL,
	"rent_amount" numeric(18, 4) NOT NULL,
	"insurance" boolean DEFAULT false NOT NULL,
	"insurance_amount" numeric(18, 4) DEFAULT '0' NOT NULL,
	"price_override" numeric(18, 4),
	"override_reason" text,
	"deposit_amount" numeric(18, 4) DEFAULT '0' NOT NULL,
	"late_fee" numeric(18, 4) DEFAULT '0' NOT NULL,
	"damage_charge" numeric(18, 4) DEFAULT '0' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rental_orders" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rental_orders_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"location_id" bigint NOT NULL,
	"rent_no" text NOT NULL,
	"contact_id" bigint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"delivery" jsonb,
	"deposit_required" numeric(18, 4) DEFAULT '0' NOT NULL,
	"discount_type" text,
	"discount_value" numeric(18, 4) DEFAULT '0' NOT NULL,
	"notes" text,
	"sale_document_id" bigint,
	"public_token" text NOT NULL,
	"confirmed_at" timestamp with time zone,
	"handed_over_at" timestamp with time zone,
	"returned_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "rental_dates_chk" CHECK (end_at > start_at),
	CONSTRAINT "rental_status_chk" CHECK (status in ('draft','confirmed','out','returned','closed','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "rental_rates" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rental_rates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"tier" text NOT NULL,
	"hours" integer NOT NULL,
	"price" numeric(18, 4) NOT NULL,
	"insurance_price" numeric(18, 4),
	"is_active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repair_jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"location_id" bigint NOT NULL,
	"job_no" text NOT NULL,
	"batch_no" text,
	"contact_id" bigint NOT NULL,
	"is_internal" boolean DEFAULT false NOT NULL,
	"product_id" bigint,
	"serial_id" bigint,
	"imei" text,
	"imei_2" text,
	"brand" text,
	"model" text,
	"colour" text,
	"problems" text[] DEFAULT '{}'::text[] NOT NULL,
	"description" text,
	"accessories_in" text[] DEFAULT '{}'::text[] NOT NULL,
	"risks" text[] DEFAULT '{}'::text[] NOT NULL,
	"condition" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"lock_type" text DEFAULT 'none' NOT NULL,
	"lock_secret" text,
	"estimate" numeric(18, 4),
	"promised_at" timestamp with time zone,
	"technician_id" bigint,
	"status" text DEFAULT 'received' NOT NULL,
	"ready_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"delivered_by" bigint,
	"approved_at" timestamp with time zone,
	"approved_by" bigint,
	"cancel_reason" text,
	"warranty_until" date,
	"is_warranty" boolean DEFAULT false NOT NULL,
	"reopened_from_job_id" bigint,
	"sale_document_id" bigint,
	"public_token" text NOT NULL,
	"notes" text,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "repair_status_chk" CHECK (status in ('received','diagnosing','waiting_approval','waiting_parts','in_progress','ready','delivered','cancelled','returned_unrepaired')),
	CONSTRAINT "repair_lock_chk" CHECK (lock_type in ('none','pin','password','pattern'))
);
--> statement-breakpoint
CREATE TABLE "repair_status_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_status_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"job_id" bigint NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"note" text,
	"user_id" bigint,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "used_device_details" (
	"serial_id" bigint PRIMARY KEY NOT NULL,
	"business_id" bigint NOT NULL,
	"purchase_document_id" bigint NOT NULL,
	"seller_contact_id" bigint NOT NULL,
	"model" text,
	"storage" text,
	"ram" text,
	"colour" text,
	"battery_health" integer,
	"included" text[] DEFAULT '{}'::text[] NOT NULL,
	"condition" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"condition_score" integer,
	"grade" text,
	"remarks" text,
	"buy_price" numeric(18, 4) NOT NULL,
	"refurbish_cost" numeric(18, 4) DEFAULT '0' NOT NULL,
	"asking_price" numeric(18, 4),
	"min_price" numeric(18, 4),
	"listed" boolean DEFAULT true NOT NULL,
	"id_proof_type" text,
	"id_proof_number" text,
	"declaration_accepted" boolean DEFAULT false NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "is_rental_fleet" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "is_used" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "is_rentable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "rental_tracking" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "rental_deposit" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "product_serials" ADD COLUMN "margin_scheme" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rental_bookings" ADD CONSTRAINT "rental_bookings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_bookings" ADD CONSTRAINT "rental_bookings_rental_id_rental_orders_id_fk" FOREIGN KEY ("rental_id") REFERENCES "public"."rental_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_bookings" ADD CONSTRAINT "rental_bookings_rental_line_id_rental_lines_id_fk" FOREIGN KEY ("rental_line_id") REFERENCES "public"."rental_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_bookings" ADD CONSTRAINT "rental_bookings_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_bookings" ADD CONSTRAINT "rental_bookings_serial_id_product_serials_id_fk" FOREIGN KEY ("serial_id") REFERENCES "public"."product_serials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_bookings" ADD CONSTRAINT "rental_bookings_late_fee_waived_by_users_id_fk" FOREIGN KEY ("late_fee_waived_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_events" ADD CONSTRAINT "rental_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_events" ADD CONSTRAINT "rental_events_rental_id_rental_orders_id_fk" FOREIGN KEY ("rental_id") REFERENCES "public"."rental_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_events" ADD CONSTRAINT "rental_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_lines" ADD CONSTRAINT "rental_lines_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_lines" ADD CONSTRAINT "rental_lines_rental_id_rental_orders_id_fk" FOREIGN KEY ("rental_id") REFERENCES "public"."rental_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_lines" ADD CONSTRAINT "rental_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_lines" ADD CONSTRAINT "rental_lines_serial_id_product_serials_id_fk" FOREIGN KEY ("serial_id") REFERENCES "public"."product_serials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_sale_document_id_documents_id_fk" FOREIGN KEY ("sale_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_rates" ADD CONSTRAINT "rental_rates_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_rates" ADD CONSTRAINT "rental_rates_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_serial_id_product_serials_id_fk" FOREIGN KEY ("serial_id") REFERENCES "public"."product_serials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_technician_id_users_id_fk" FOREIGN KEY ("technician_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_delivered_by_users_id_fk" FOREIGN KEY ("delivered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_sale_document_id_documents_id_fk" FOREIGN KEY ("sale_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_status_events" ADD CONSTRAINT "repair_status_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_status_events" ADD CONSTRAINT "repair_status_events_job_id_repair_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."repair_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_status_events" ADD CONSTRAINT "repair_status_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "used_device_details" ADD CONSTRAINT "used_device_details_serial_id_product_serials_id_fk" FOREIGN KEY ("serial_id") REFERENCES "public"."product_serials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "used_device_details" ADD CONSTRAINT "used_device_details_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "used_device_details" ADD CONSTRAINT "used_device_details_purchase_document_id_documents_id_fk" FOREIGN KEY ("purchase_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "used_device_details" ADD CONSTRAINT "used_device_details_seller_contact_id_contacts_id_fk" FOREIGN KEY ("seller_contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "used_device_details" ADD CONSTRAINT "used_device_details_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rental_bookings_serial_idx" ON "rental_bookings" USING btree ("serial_id","start_at") WHERE status in ('held','out');--> statement-breakpoint
CREATE INDEX "rental_bookings_product_idx" ON "rental_bookings" USING btree ("business_id","product_id","start_at") WHERE status in ('held','out');--> statement-breakpoint
CREATE INDEX "rental_events_rental_idx" ON "rental_events" USING btree ("rental_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "rental_orders_no_uq" ON "rental_orders" USING btree ("business_id","rent_no");--> statement-breakpoint
CREATE UNIQUE INDEX "rental_orders_token_uq" ON "rental_orders" USING btree ("public_token");--> statement-breakpoint
CREATE INDEX "rental_orders_status_idx" ON "rental_orders" USING btree ("business_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "rental_rates_uq" ON "rental_rates" USING btree ("business_id","product_id","tier","hours");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_jobs_no_uq" ON "repair_jobs" USING btree ("business_id","job_no");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_jobs_token_uq" ON "repair_jobs" USING btree ("public_token");--> statement-breakpoint
CREATE INDEX "repair_jobs_open_idx" ON "repair_jobs" USING btree ("business_id","location_id","status") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "repair_jobs_imei_idx" ON "repair_jobs" USING btree ("business_id","imei");--> statement-breakpoint
CREATE INDEX "repair_jobs_tech_idx" ON "repair_jobs" USING btree ("business_id","technician_id","status");--> statement-breakpoint
CREATE INDEX "repair_status_events_job_idx" ON "repair_status_events" USING btree ("job_id","at");--> statement-breakpoint
CREATE INDEX "used_device_details_listed_idx" ON "used_device_details" USING btree ("business_id","listed");