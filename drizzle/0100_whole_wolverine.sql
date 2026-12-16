ALTER TABLE "devices" ADD COLUMN "sync_detail" jsonb;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "check_wanted_at" timestamp with time zone;