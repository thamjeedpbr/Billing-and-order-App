ALTER TABLE "subscriptions" ADD COLUMN "custom_price" numeric(18, 4);--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "custom_period" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "price_note" text;