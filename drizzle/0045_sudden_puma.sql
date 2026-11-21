CREATE TABLE "platform_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"is_secret" boolean DEFAULT false NOT NULL,
	"updated_by" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ecom_online_payments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ecom_online_payments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"mode" text NOT NULL,
	"purpose" text NOT NULL,
	"document_id" bigint,
	"contact_id" bigint NOT NULL,
	"rzp_order_id" text NOT NULL,
	"amount" numeric(18, 4) NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"rzp_payment_id" text,
	"method" text,
	"error" text,
	"payment_id" bigint,
	"refunds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ecom_payment_accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ecom_payment_accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"provider" text DEFAULT 'razorpay' NOT NULL,
	"mode" text NOT NULL,
	"key_id" text NOT NULL,
	"key_secret" text NOT NULL,
	"webhook_secret" text,
	"webhook_token" text NOT NULL,
	"checked_at" timestamp with time zone,
	"check_error" text,
	"on_checkout" boolean DEFAULT true NOT NULL,
	"on_bills" boolean DEFAULT true NOT NULL,
	"online_only" boolean DEFAULT false NOT NULL,
	"when_less" text DEFAULT 'refund' NOT NULL,
	"updated_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ecom_online_payments" ADD CONSTRAINT "ecom_online_payments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecom_online_payments" ADD CONSTRAINT "ecom_online_payments_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecom_payment_accounts" ADD CONSTRAINT "ecom_payment_accounts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ecom_online_payments_order_uq" ON "ecom_online_payments" USING btree ("rzp_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ecom_online_payments_payment_uq" ON "ecom_online_payments" USING btree ("business_id","rzp_payment_id") WHERE rzp_payment_id is not null;--> statement-breakpoint
CREATE INDEX "ecom_online_payments_doc_idx" ON "ecom_online_payments" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ecom_payment_accounts_mode_uq" ON "ecom_payment_accounts" USING btree ("business_id","provider","mode");--> statement-breakpoint
CREATE UNIQUE INDEX "ecom_payment_accounts_webhook_uq" ON "ecom_payment_accounts" USING btree ("webhook_token");