CREATE TABLE "investment_deals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "investment_deals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"deal_no" text NOT NULL,
	"purchase_id" bigint NOT NULL,
	"investor_total" numeric(18, 4) NOT NULL,
	"payment_id" bigint,
	"status" text DEFAULT 'open' NOT NULL,
	"note" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "investment_deals_status_chk" CHECK (status in ('open','settled','cancelled')),
	CONSTRAINT "investment_deals_total_chk" CHECK (investor_total > 0)
);
--> statement-breakpoint
CREATE TABLE "investment_stakes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "investment_stakes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"deal_id" bigint NOT NULL,
	"investor_id" bigint NOT NULL,
	"amount" numeric(18, 4) NOT NULL,
	"share_pct" numeric(7, 4) NOT NULL,
	"from_locked" numeric(18, 4) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investment_stakes_amount_chk" CHECK (amount > 0),
	CONSTRAINT "investment_stakes_share_chk" CHECK (share_pct >= 0 and share_pct <= 100)
);
--> statement-breakpoint
ALTER TABLE "investor_entries" DROP CONSTRAINT "investor_entries_kind_chk";--> statement-breakpoint
ALTER TABLE "investor_entries" ADD COLUMN "deal_id" bigint;--> statement-breakpoint
ALTER TABLE "investors" ADD COLUMN "invested_amount" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "investment_deals" ADD CONSTRAINT "investment_deals_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_deals" ADD CONSTRAINT "investment_deals_purchase_id_documents_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_deals" ADD CONSTRAINT "investment_deals_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_deals" ADD CONSTRAINT "investment_deals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_stakes" ADD CONSTRAINT "investment_stakes_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_stakes" ADD CONSTRAINT "investment_stakes_deal_id_investment_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."investment_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_stakes" ADD CONSTRAINT "investment_stakes_investor_id_investors_id_fk" FOREIGN KEY ("investor_id") REFERENCES "public"."investors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "investment_deals_no_uq" ON "investment_deals" USING btree ("business_id","deal_no");--> statement-breakpoint
CREATE UNIQUE INDEX "investment_deals_purchase_uq" ON "investment_deals" USING btree ("purchase_id") WHERE status <> 'cancelled';--> statement-breakpoint
CREATE UNIQUE INDEX "investment_stakes_uq" ON "investment_stakes" USING btree ("deal_id","investor_id");--> statement-breakpoint
CREATE INDEX "investment_stakes_investor_idx" ON "investment_stakes" USING btree ("investor_id");--> statement-breakpoint
ALTER TABLE "investor_entries" ADD CONSTRAINT "investor_entries_deal_id_investment_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."investment_deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_entries" ADD CONSTRAINT "investor_entries_kind_chk" CHECK (kind in ('lock','unlock','invest','capital_return'));--> statement-breakpoint
ALTER TABLE "investors" ADD CONSTRAINT "investors_invested_chk" CHECK (invested_amount >= 0);