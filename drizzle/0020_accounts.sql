CREATE TABLE "journal_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "journal_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"journal_id" bigint NOT NULL,
	"line_no" integer NOT NULL,
	"dr_key" text NOT NULL,
	"cr_key" text NOT NULL,
	"amount" numeric(18, 4) NOT NULL,
	"narration" text,
	CONSTRAINT "journal_lines_amount_chk" CHECK (amount > 0),
	CONSTRAINT "journal_lines_sides_chk" CHECK (dr_key <> cr_key)
);
--> statement-breakpoint
CREATE TABLE "journals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "journals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"location_id" bigint,
	"doc_no" text NOT NULL,
	"journal_date" timestamp with time zone NOT NULL,
	"narration" text,
	"total" numeric(18, 4) NOT NULL,
	"created_by" bigint NOT NULL,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ledgers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ledgers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"group_key" text NOT NULL,
	"opening_balance" numeric(18, 4) DEFAULT '0' NOT NULL,
	"opening_dc" text DEFAULT 'dr' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "ledger_key" text;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_journal_id_journals_id_fk" FOREIGN KEY ("journal_id") REFERENCES "public"."journals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journals" ADD CONSTRAINT "journals_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journals" ADD CONSTRAINT "journals_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journals" ADD CONSTRAINT "journals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledgers" ADD CONSTRAINT "ledgers_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "journal_lines_journal_idx" ON "journal_lines" USING btree ("journal_id");--> statement-breakpoint
CREATE INDEX "journal_lines_dr_idx" ON "journal_lines" USING btree ("dr_key");--> statement-breakpoint
CREATE INDEX "journal_lines_cr_idx" ON "journal_lines" USING btree ("cr_key");--> statement-breakpoint
CREATE UNIQUE INDEX "journals_docno_uq" ON "journals" USING btree ("business_id","doc_no");--> statement-breakpoint
CREATE INDEX "journals_date_idx" ON "journals" USING btree ("business_id","journal_date");--> statement-breakpoint
CREATE UNIQUE INDEX "ledgers_name_uq" ON "ledgers" USING btree ("business_id",lower("name")) WHERE deleted_at is null;