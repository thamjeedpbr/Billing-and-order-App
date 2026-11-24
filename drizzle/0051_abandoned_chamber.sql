CREATE TABLE "zatca_documents" (
	"document_id" bigint PRIMARY KEY NOT NULL,
	"business_id" bigint NOT NULL,
	"unit_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"doc_type" text NOT NULL,
	"uuid" uuid NOT NULL,
	"icv" bigint NOT NULL,
	"pih" text NOT NULL,
	"hash" text NOT NULL,
	"qr" text NOT NULL,
	"xml" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"http" integer,
	"warnings" jsonb,
	"errors" jsonb,
	"cleared_xml" text,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "zatca_units" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "zatca_units_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"env" text DEFAULT 'sandbox' NOT NULL,
	"common_name" text NOT NULL,
	"serial_number" text NOT NULL,
	"org_unit" text NOT NULL,
	"invoice_types" text DEFAULT '1100' NOT NULL,
	"private_key" text NOT NULL,
	"csr" text,
	"compliance_request_id" text,
	"compliance_token" text,
	"compliance_secret" text,
	"production_token" text,
	"production_secret" text,
	"certificate" text,
	"cert_expires_at" timestamp with time zone,
	"status" text DEFAULT 'new' NOT NULL,
	"icv" bigint DEFAULT 0 NOT NULL,
	"last_hash" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "zatca_documents" ADD CONSTRAINT "zatca_documents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_documents" ADD CONSTRAINT "zatca_documents_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_documents" ADD CONSTRAINT "zatca_documents_unit_id_zatca_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."zatca_units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_units" ADD CONSTRAINT "zatca_units_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "zatca_documents_unit_icv_uq" ON "zatca_documents" USING btree ("unit_id","icv");--> statement-breakpoint
CREATE INDEX "zatca_documents_status_idx" ON "zatca_documents" USING btree ("business_id","status");--> statement-breakpoint
CREATE INDEX "zatca_units_business_idx" ON "zatca_units" USING btree ("business_id","status");