CREATE TABLE "zatca_attempts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "zatca_attempts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"document_id" bigint NOT NULL,
	"uuid" uuid NOT NULL,
	"mode" text NOT NULL,
	"http" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"ms" integer,
	"warnings" jsonb,
	"errors" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "zatca_versions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "zatca_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"document_id" bigint NOT NULL,
	"unit_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"doc_type" text NOT NULL,
	"uuid" uuid NOT NULL,
	"icv" bigint NOT NULL,
	"pih" text NOT NULL,
	"hash" text NOT NULL,
	"xml" text NOT NULL,
	"status" text NOT NULL,
	"http" integer,
	"errors" jsonb,
	"warnings" jsonb,
	"signed_at" timestamp with time zone NOT NULL,
	"replaced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_addresses" ADD COLUMN "building_no" text;--> statement-breakpoint
ALTER TABLE "contact_addresses" ADD COLUMN "district" text;--> statement-breakpoint
ALTER TABLE "contact_addresses" ADD COLUMN "additional_no" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "buyer_id_scheme" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "buyer_id" text;--> statement-breakpoint
ALTER TABLE "zatca_attempts" ADD CONSTRAINT "zatca_attempts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_attempts" ADD CONSTRAINT "zatca_attempts_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_versions" ADD CONSTRAINT "zatca_versions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_versions" ADD CONSTRAINT "zatca_versions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_versions" ADD CONSTRAINT "zatca_versions_unit_id_zatca_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."zatca_units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "zatca_attempts_document_idx" ON "zatca_attempts" USING btree ("document_id","at");--> statement-breakpoint
CREATE INDEX "zatca_attempts_business_idx" ON "zatca_attempts" USING btree ("business_id","at");--> statement-breakpoint
CREATE INDEX "zatca_versions_document_idx" ON "zatca_versions" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "zatca_versions_unit_icv_uq" ON "zatca_versions" USING btree ("unit_id","icv");