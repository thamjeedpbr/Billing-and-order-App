ALTER TABLE "devices" ADD COLUMN "work_as" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "work_as_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "counter_of" bigint;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "counter_at" timestamp with time zone;