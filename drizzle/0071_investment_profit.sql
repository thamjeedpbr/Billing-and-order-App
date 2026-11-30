ALTER TABLE "investor_entries" DROP CONSTRAINT "investor_entries_kind_chk";--> statement-breakpoint
ALTER TABLE "investment_deals" ADD COLUMN "settled_units" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "investment_deals" ADD COLUMN "settled_cost" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "investment_deals" ADD COLUMN "settled_sales" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "investment_deals" ADD COLUMN "settled_profit" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "investment_deals" ADD COLUMN "owner_profit" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "investment_stakes" ADD COLUMN "profit_amount" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "investment_stakes" ADD COLUMN "profit_payment_id" bigint;--> statement-breakpoint
ALTER TABLE "investment_stakes" ADD COLUMN "profit_expense_id" bigint;--> statement-breakpoint
ALTER TABLE "investment_stakes" ADD CONSTRAINT "investment_stakes_profit_payment_id_payments_id_fk" FOREIGN KEY ("profit_payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investment_stakes" ADD CONSTRAINT "investment_stakes_profit_expense_id_documents_id_fk" FOREIGN KEY ("profit_expense_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_entries" ADD CONSTRAINT "investor_entries_kind_chk" CHECK (kind in ('lock','unlock','invest','capital_return','profit'));