ALTER TABLE "money_vouchers" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD COLUMN "to_location_id" bigint;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD COLUMN "to_account_id" bigint;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD COLUMN "confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD COLUMN "confirmed_by" bigint;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD CONSTRAINT "money_vouchers_to_location_id_locations_id_fk" FOREIGN KEY ("to_location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD CONSTRAINT "money_vouchers_to_account_id_payment_accounts_id_fk" FOREIGN KEY ("to_account_id") REFERENCES "public"."payment_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD CONSTRAINT "money_vouchers_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "money_vouchers_waiting_idx" ON "money_vouchers" USING btree ("business_id","to_location_id") WHERE reason = 'branch' and confirmed_at is null and cancelled_at is null;