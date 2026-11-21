CREATE TABLE "ecom_customer_sessions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ecom_customer_sessions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"contact_id" bigint NOT NULL,
	"token_hash" text NOT NULL,
	"mode" text NOT NULL,
	"key_id" bigint,
	"channel" text,
	"device" text,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ecom_otp_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ecom_otp_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"key_id" bigint,
	"mode" text NOT NULL,
	"phone_hash" text NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"failed_reason" text,
	"wa_message_id" text,
	"ip" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_addresses" ADD COLUMN "source" text DEFAULT 'staff' NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "ecom_linked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "ecom_last_login_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "ecom_test" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ecom_customer_sessions" ADD CONSTRAINT "ecom_customer_sessions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecom_customer_sessions" ADD CONSTRAINT "ecom_customer_sessions_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ecom_customer_sessions_hash_uq" ON "ecom_customer_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "ecom_customer_sessions_contact_idx" ON "ecom_customer_sessions" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "ecom_otp_requests_phone_idx" ON "ecom_otp_requests" USING btree ("business_id","phone_hash","created_at");--> statement-breakpoint
CREATE INDEX "ecom_otp_requests_business_idx" ON "ecom_otp_requests" USING btree ("business_id","created_at");--> statement-breakpoint
CREATE INDEX "ecom_otp_requests_ip_idx" ON "ecom_otp_requests" USING btree ("ip","created_at");--> statement-breakpoint
CREATE INDEX "ecom_otp_requests_wa_idx" ON "ecom_otp_requests" USING btree ("wa_message_id");