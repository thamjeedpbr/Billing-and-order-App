ALTER TABLE "devices" ADD COLUMN "sync_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sync_pending" boolean;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "sync_report_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "is_hub" boolean;