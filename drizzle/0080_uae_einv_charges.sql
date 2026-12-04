CREATE TABLE "einv_payments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "einv_payments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"period" text NOT NULL,
	"bills" integer DEFAULT 0 NOT NULL,
	"amount" numeric(18, 4) DEFAULT '0' NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"note" text,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "einv_assignments" ADD COLUMN "bills_included" integer;--> statement-breakpoint
ALTER TABLE "einv_assignments" ADD COLUMN "bills_per" text DEFAULT 'month' NOT NULL;--> statement-breakpoint
ALTER TABLE "einv_assignments" ADD COLUMN "over_limit" text DEFAULT 'charge' NOT NULL;--> statement-breakpoint
ALTER TABLE "einv_assignments" ADD COLUMN "warn_pct" integer DEFAULT 80 NOT NULL;--> statement-breakpoint
CREATE INDEX "einv_payments_business_idx" ON "einv_payments" USING btree ("business_id","period");