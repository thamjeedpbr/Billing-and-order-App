ALTER TABLE "log_databases" ADD COLUMN "last_write_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "log_databases" ADD COLUMN "waiting" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "log_databases" ADD COLUMN "copy_from_sealed" text;--> statement-breakpoint
ALTER TABLE "log_databases" ADD COLUMN "copy_from_host" text;--> statement-breakpoint
ALTER TABLE "log_databases" ADD COLUMN "copy_cursor" jsonb;--> statement-breakpoint
ALTER TABLE "log_databases" ADD COLUMN "copy_copied" integer DEFAULT 0 NOT NULL;