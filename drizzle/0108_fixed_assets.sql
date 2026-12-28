CREATE TABLE "depreciation_entries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "depreciation_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"asset_id" bigint NOT NULL,
	"month" date NOT NULL,
	"amount" numeric(18, 4) NOT NULL,
	"journal_id" bigint NOT NULL,
	"reversal_journal_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "depreciation_entries_amount_chk" CHECK (amount > 0)
);
--> statement-breakpoint
CREATE TABLE "fixed_assets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "fixed_assets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"document_id" bigint,
	"ledger_id" bigint NOT NULL,
	"name" text NOT NULL,
	"cost" numeric(18, 4) NOT NULL,
	"in_use_from" date NOT NULL,
	"method" text,
	"life_years" numeric(7, 2),
	"yearly_rate" numeric(7, 4),
	"scrap_value" numeric(18, 4) DEFAULT '0' NOT NULL,
	"opening_depreciation" numeric(18, 4) DEFAULT '0' NOT NULL,
	"opening_upto" date,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "fixed_assets_method_chk" CHECK (method is null or method = 'none' or (method = 'straight' and life_years > 0) or (method = 'reducing' and yearly_rate > 0 and yearly_rate <= 100)),
	CONSTRAINT "fixed_assets_amounts_chk" CHECK (cost > 0 and scrap_value >= 0 and opening_depreciation >= 0)
);
--> statement-breakpoint
ALTER TABLE "depreciation_entries" ADD CONSTRAINT "depreciation_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_entries" ADD CONSTRAINT "depreciation_entries_asset_id_fixed_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."fixed_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_entries" ADD CONSTRAINT "depreciation_entries_journal_id_journals_id_fk" FOREIGN KEY ("journal_id") REFERENCES "public"."journals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_entries" ADD CONSTRAINT "depreciation_entries_reversal_journal_id_journals_id_fk" FOREIGN KEY ("reversal_journal_id") REFERENCES "public"."journals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_ledger_id_ledgers_id_fk" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "depreciation_entries_month_uq" ON "depreciation_entries" USING btree ("asset_id","month") WHERE reversal_journal_id is null;--> statement-breakpoint
CREATE INDEX "depreciation_entries_business_idx" ON "depreciation_entries" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "depreciation_entries_journal_idx" ON "depreciation_entries" USING btree ("journal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_assets_document_uq" ON "fixed_assets" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "fixed_assets_business_idx" ON "fixed_assets" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "fixed_assets_ledger_idx" ON "fixed_assets" USING btree ("ledger_id");